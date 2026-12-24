use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenCodeHealthStatus {
    pub healthy: bool,
    pub hostname: String,
    pub port: u16,
    pub managed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenCodeLogLine {
    pub stream: String,
    pub line: String,
    pub ts: u64,
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x00002000;

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *mut c_void, lp_name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            h_job: *mut c_void,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: *mut c_void, h_process: *mut c_void) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    pub struct JobHandle(*mut c_void);
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    impl Drop for JobHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    pub fn assign_child_to_kill_on_close_job(child: &Child) -> Option<JobHandle> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &info as *const _ as *const c_void,
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            );
            if ok == 0 {
                CloseHandle(job);
                return None;
            }
            let proc_handle = child.as_raw_handle() as *mut c_void;
            if AssignProcessToJobObject(job, proc_handle) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(JobHandle(job))
        }
    }
}

#[derive(Clone)]
pub struct OpenCodeManager {
    child: Arc<Mutex<Option<Child>>>,
    #[cfg(windows)]
    job_handle: Arc<Mutex<Option<win_job::JobHandle>>>,
    server_password: Arc<Mutex<Option<String>>>,
    recent_logs: Arc<Mutex<Vec<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    app_handle: Arc<Mutex<Option<AppHandle>>>,
    pub hostname: String,
    pub port: u16,
}

impl Default for OpenCodeManager {
    fn default() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            #[cfg(windows)]
            job_handle: Arc::new(Mutex::new(None)),
            server_password: Arc::new(Mutex::new(None)),
            recent_logs: Arc::new(Mutex::new(Vec::new())),
            last_error: Arc::new(Mutex::new(None)),
            app_handle: Arc::new(Mutex::new(None)),
            hostname: "127.0.0.1".to_string(),
            port: 4096,
        }
    }
}

impl OpenCodeManager {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Store the Tauri AppHandle so stdout/stderr log lines can be emitted
    /// to the frontend as `opencode-log` events.
    pub fn set_app_handle(&self, app: AppHandle) {
        *self.app_handle.lock().unwrap() = Some(app);
    }

    /// Build an enriched PATH containing user-level OpenCode and npm bin directories
    pub fn build_enriched_path() -> String {
        let current_path = std::env::var("PATH").unwrap_or_default();
        let mut extra_dirs: Vec<String> = Vec::new();

        if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            let opencode_bin = Path::new(&profile).join(".opencode").join("bin");
            if let Some(s) = opencode_bin.to_str() {
                extra_dirs.push(s.to_string());
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            let npm_bin = Path::new(&appdata).join("npm");
            if let Some(s) = npm_bin.to_str() {
                extra_dirs.push(s.to_string());
            }
        }

        let sep = if cfg!(windows) { ";" } else { ":" };
        let mut parts: Vec<String> = Vec::new();
        for dir in extra_dirs {
            if !dir.is_empty() && !current_path.to_lowercase().contains(&dir.to_lowercase()) {
                parts.push(dir);
            }
        }
        if !current_path.is_empty() {
            parts.push(current_path);
        }
        parts.join(sep)
    }

    /// Check if an external/unauthenticated OpenCode server is responding on this port
    async fn is_unauthenticated_healthy(&self) -> bool {
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_millis(1500))
            .build()
        {
            Ok(c) => c,
            Err(_) => return false,
        };

        for endpoint in ["/global/health", "/session", "/path"] {
            let url = format!("http://{}:{}{}", self.hostname, self.port, endpoint);
            if let Ok(res) = client.get(&url).send().await {
                if res.status().is_success() {
                    return true;
                }
            }
        }
        false
    }

    /// Reclaim port on Windows by killing any stale PID listening on self.port
    #[cfg(windows)]
    fn reclaim_stale_port_process(&self) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(output) = Command::new("netstat")
            .args(["-ano"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            let port_needle = format!(":{}", self.port);
            let mut killed_pids = std::collections::HashSet::new();
            for line in text.lines() {
                if line.contains(&port_needle) && line.contains("LISTENING") {
                    if let Some(pid_str) = line.split_whitespace().last() {
                        if let Ok(pid) = pid_str.parse::<u32>() {
                            if pid > 0 && killed_pids.insert(pid) {
                                let _ = Command::new("taskkill")
                                    .args(["/F", "/T", "/PID", &pid.to_string()])
                                    .creation_flags(CREATE_NO_WINDOW)
                                    .output();
                            }
                        }
                    }
                }
            }
        }
    }

    /// Check if OpenCode server is responding to authenticated health check
    pub async fn is_healthy(&self) -> bool {
        let password = {
            let guard = self.server_password.lock().unwrap();
            guard.clone()
        };

        let Some(password) = password else {
            return self.is_unauthenticated_healthy().await;
        };

        let client = match reqwest::Client::builder()
            .timeout(Duration::from_millis(1500))
            .build()
        {
            Ok(c) => c,
            Err(_) => return false,
        };

        for endpoint in ["/global/health", "/session", "/path"] {
            let url = format!("http://{}:{}{}", self.hostname, self.port, endpoint);
            if let Ok(res) = client
                .get(&url)
                .basic_auth("opencode", Some(&password))
                .send()
                .await
            {
                if res.status().is_success() {
                    return true;
                }
            }
        }

        false
    }

    /// Check whether the managed child process is currently alive
    pub fn is_child_alive(&self) -> bool {
        let mut guard = self.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(None) => true, // Still running
                Ok(Some(_)) => {
                    // Process has terminated
                    *guard = None;
                    false
                }
                Err(_) => false,
            }
        } else {
            false
        }
    }

    /// Locate the opencode executable on the local system
    #[allow(dead_code)]
    pub fn locate_opencode_binary() -> Result<PathBuf, String> {
        let enriched_path = Self::build_enriched_path();

        // 1. Query PATH using `cmd.exe /c where opencode` on Windows
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            if let Ok(output) = Command::new("cmd.exe")
                .args(["/c", "where", "opencode"])
                .env("PATH", &enriched_path)
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                if output.status.success() {
                    let text = String::from_utf8_lossy(&output.stdout);
                    // Prefer .exe or .cmd over extensionless POSIX shim
                    let lines: Vec<&str> = text
                        .lines()
                        .map(|l| l.trim())
                        .filter(|l| !l.is_empty() && Path::new(l).exists())
                        .collect();
                    if let Some(preferred) = lines
                        .iter()
                        .find(|l| l.ends_with(".exe") || l.ends_with(".cmd"))
                    {
                        return Ok(PathBuf::from(preferred));
                    }
                    if let Some(first) = lines.first() {
                        return Ok(PathBuf::from(first));
                    }
                }
            }
        }

        // 2. Check common user-level install locations on Windows
        if let Ok(profile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            for candidate in [
                Path::new(&profile).join(".opencode").join("bin").join("opencode.exe"),
                Path::new(&profile).join(".bun").join("bin").join("opencode.exe"),
            ] {
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }

        if let Ok(appdata) = std::env::var("APPDATA") {
            for candidate in [
                Path::new(&appdata).join("npm").join("opencode.cmd"),
                Path::new(&appdata)
                    .join("npm")
                    .join("node_modules")
                    .join("opencode-ai")
                    .join("bin")
                    .join("opencode.exe"),
            ] {
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }

        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            for candidate in [
                Path::new(&local_appdata)
                    .join("Programs")
                    .join("opencode")
                    .join("opencode.exe"),
                Path::new(&local_appdata)
                    .join("npm")
                    .join("node_modules")
                    .join("opencode-ai")
                    .join("bin")
                    .join("opencode.exe"),
            ] {
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }

        Err("opencode not found in PATH or standard install directories (%USERPROFILE%\\.opencode\\bin, %USERPROFILE%\\.bun\\bin, %APPDATA%\\npm, %LOCALAPPDATA%\\Programs\\opencode)".to_string())
    }

    /// Generate an unguessable 32-character random hex token for server authentication
    fn generate_secure_token() -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(123456789);
        let pid = std::process::id();
        let ptr = &nanos as *const u128 as usize;

        let mut state = nanos ^ ((pid as u128) << 64) ^ (ptr as u128);
        let mut hex = String::with_capacity(32);
        for _ in 0..4 {
            state = state.wrapping_add(0x9E3779B97F4A7C15_u128);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9_u128);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB_u128);
            let val = (z ^ (z >> 31)) as u64;
            hex.push_str(&format!("{:08x}", val as u32));
        }
        hex
    }

    fn set_last_error(&self, err: Option<String>) {
        let mut guard = self.last_error.lock().unwrap();
        *guard = err;
    }

    fn spawn_opencode_command(
        &self,
        exe_path: &Path,
        work_dir: &Path,
        enriched_path: &str,
        password: &str,
        with_port_flags: bool,
        freellmapi_env: Option<&crate::freellmapi::FreeLLMOpenCodeEnv>,
    ) -> Result<Child, String> {
        #[cfg(windows)]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let exe_str = exe_path.to_string_lossy();
            let mut c = Command::new("cmd.exe");
            c.arg("/c").arg(exe_str.as_ref()).arg("serve");
            if with_port_flags {
                c.arg("--port")
                    .arg(self.port.to_string())
                    .arg("--hostname")
                    .arg(&self.hostname);
            }
            c.creation_flags(CREATE_NO_WINDOW);
            c
        };

        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new(exe_path);
            c.arg("serve");
            if with_port_flags {
                c.arg("--port")
                    .arg(self.port.to_string())
                    .arg("--hostname")
                    .arg(&self.hostname);
            }
            c
        };

        cmd.current_dir(work_dir)
            .env("PATH", enriched_path)
            .env("OPENCODE_SERVER_PASSWORD", password)
            .env("OPENCODE_SERVER_USERNAME", "opencode")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(fl) = freellmapi_env {
            cmd.env("FREELLMAPI_API_KEY", &fl.api_key)
                .env("OPENCODE_CONFIG_CONTENT", &fl.config_content);
        }

        cmd.spawn().map_err(|e| {
            format!(
                "Failed to spawn OpenCode ('{}') in '{}': {}",
                exe_path.display(),
                work_dir.display(),
                e
            )
        })
    }

    fn attach_log_pipes(&self, child: &mut Child) {
        let log_file_path = std::env::temp_dir().join("opencode-server.log");
        let _ = std::fs::write(&log_file_path, "");

        let log_path = log_file_path.clone();
        let logs_arc = self.recent_logs.clone();
        let app_handle = self.app_handle.lock().unwrap().clone();

        let push_log: Arc<dyn Fn(String, String) + Send + Sync> =
            Arc::new(move |stream: String, line: String| {
                let _ = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&log_path)
                    .and_then(|mut f| writeln!(f, "[{}] {}", stream, line));
                {
                    let mut buffer = logs_arc.lock().unwrap();
                    if buffer.len() > 50 {
                        buffer.remove(0);
                    }
                    buffer.push(line.clone());
                }
                if let Some(app) = app_handle.as_ref() {
                    let _ = app.emit(
                        "opencode-log",
                        OpenCodeLogLine {
                            stream,
                            line,
                            ts: SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map(|d| d.as_millis())
                                .unwrap_or(0) as u64,
                        },
                    );
                }
            });

        let stderr = child.stderr.take();
        if let Some(err_pipe) = stderr {
            let push_log = push_log.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(err_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    push_log("stderr".to_string(), line);
                }
            });
        }

        let stdout = child.stdout.take();
        if let Some(out_pipe) = stdout {
            let push_log = push_log.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(out_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    push_log("stdout".to_string(), line);
                }
            });
        }
    }

    /// Start the OpenCode server child process if not already running
    pub async fn ensure_started(&self) -> Result<(), String> {
        self.ensure_started_in(None).await
    }

    /// Start the OpenCode server child process in an optional workspace directory
    pub async fn ensure_started_in(&self, workspace_dir: Option<&str>) -> Result<(), String> {
        self.set_last_error(None);

        // 1. If already responding to authenticated check, reuse existing instance
        if self.is_healthy().await {
            return Ok(());
        }

        // 2. Check if a previously spawned child is still in state
        {
            let mut guard = self.child.lock().unwrap();
            if let Some(child) = guard.as_mut() {
                match child.try_wait() {
                    Ok(None) => {}
                    Ok(Some(exit)) => {
                        *guard = None;
                        let last_logs = self.recent_logs.lock().unwrap().join("\n");
                        eprintln!(
                            "[LEVIATHAN OpenCode] Previous process terminated unexpectedly (code: {:?}). Logs: {}",
                            exit.code(),
                            last_logs
                        );
                    }
                    Err(_) => {
                        *guard = None;
                    }
                }
            }
        }

        // 3. Resolve exact OpenCode executable path
        let exe_path = match Self::locate_opencode_binary() {
            Ok(p) => p,
            Err(e) => {
                self.set_last_error(Some(e.clone()));
                return Err(e);
            }
        };

        // 4. Generate random per-launch authentication password
        let new_password = Self::generate_secure_token();
        {
            let mut pw_guard = self.server_password.lock().unwrap();
            *pw_guard = Some(new_password.clone());
        }

        {
            let mut logs = self.recent_logs.lock().unwrap();
            logs.clear();
        }

        // Check if target port is already occupied: adopt if healthy, otherwise reclaim stale PID
        if let Err(e) = std::net::TcpListener::bind((self.hostname.as_str(), self.port)) {
            if e.kind() == std::io::ErrorKind::AddrInUse {
                if self.is_unauthenticated_healthy().await {
                    let mut pw_guard = self.server_password.lock().unwrap();
                    *pw_guard = None;
                    self.set_last_error(None);
                    return Ok(());
                }

                #[cfg(windows)]
                {
                    self.reclaim_stale_port_process();
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
        }

        // 5. Determine working directory (explicit workspace -> project root -> current dir)
        let work_dir: PathBuf = workspace_dir
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .or_else(crate::token::find_project_root)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("."));

        let enriched_path = Self::build_enriched_path();
        let freellmapi_env = crate::freellmapi::build_opencode_env().await;

        // 6. Spawn with --port/--hostname, with automatic fallback to bare `serve` if unrecognized flag
        let mut with_port_flags = true;
        let mut retried_bare_serve = false;

        'attempt: loop {
            let mut child = match self.spawn_opencode_command(
                &exe_path,
                &work_dir,
                &enriched_path,
                &new_password,
                with_port_flags,
                freellmapi_env.as_ref(),
            ) {
                Ok(c) => c,
                Err(e) => {
                    self.set_last_error(Some(e.clone()));
                    return Err(e);
                }
            };

            self.attach_log_pipes(&mut child);

            #[cfg(windows)]
            {
                let job = win_job::assign_child_to_kill_on_close_job(&child);
                let mut jg = self.job_handle.lock().unwrap();
                *jg = job;
            }

            {
                let mut guard = self.child.lock().unwrap();
                *guard = Some(child);
            }

            // 7. Wait for readiness with bounded timeout (8 seconds, polling every 400ms)
            let start = Instant::now();
            let timeout = Duration::from_secs(8);

            while start.elapsed() < timeout {
                let exited = {
                    let mut guard = self.child.lock().unwrap();
                    if let Some(c) = guard.as_mut() {
                        match c.try_wait() {
                            Ok(Some(status)) => {
                                *guard = None;
                                Some(status.code())
                            }
                            _ => None,
                        }
                    } else {
                        None
                    }
                };

                if let Some(code) = exited {
                    // Give log threads a brief moment to flush stderr
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    let err_logs = self.recent_logs.lock().unwrap().join(" | ");
                    let lower = err_logs.to_lowercase();
                    if with_port_flags
                        && !retried_bare_serve
                        && (lower.contains("unrecognized")
                            || lower.contains("unknown option")
                            || lower.contains("unknown argument"))
                    {
                        retried_bare_serve = true;
                        with_port_flags = false;
                        self.recent_logs.lock().unwrap().clear();
                        continue 'attempt;
                    }

                    let err_msg = format!(
                        "OpenCode exited (code {:?}): {}",
                        code,
                        if err_logs.is_empty() {
                            "No stderr captured".to_string()
                        } else {
                            err_logs
                        }
                    );
                    self.set_last_error(Some(err_msg.clone()));
                    return Err(err_msg);
                }

                if self.is_healthy().await {
                    self.set_last_error(None);
                    return Ok(());
                }

                tokio::time::sleep(Duration::from_millis(400)).await;
            }

            break;
        }

        // If timed out, capture logs before shutting down
        let timeout_logs = self.recent_logs.lock().unwrap().join(" | ");
        self.shutdown();
        let err_msg = format!(
            "OpenCode failed to respond on {}:{} within 8s. {}",
            self.hostname,
            self.port,
            if timeout_logs.is_empty() {
                "No stderr captured (check opencode-server.log in temp)".to_string()
            } else {
                timeout_logs
            }
        );
        self.set_last_error(Some(err_msg.clone()));
        Err(err_msg)
    }

    /// Retrieve the current authentication password (kept exclusively inside native memory)
    #[allow(dead_code)]
    pub fn get_server_password(&self) -> Result<String, String> {
        let guard = self.server_password.lock().unwrap();
        guard
            .clone()
            .ok_or_else(|| "OpenCode server is not initialized or authenticated".to_string())
    }

    /// Obtain an authenticated HTTP client for OpenCode API communication
    pub fn get_client(&self) -> Result<crate::opencode_client::OpenCodeClient, String> {
        let password = self.get_server_password()?;
        crate::opencode_client::OpenCodeClient::new(&self.hostname, self.port, &password)
    }

    /// Shut down the OpenCode child process owned by LEVIATHAN
    pub fn shutdown(&self) {
        let mut guard = self.child.lock().unwrap();
        if let Some(mut child) = guard.take() {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let _ = Command::new("taskkill")
                    .args(["/F", "/T", "/PID", &child.id().to_string()])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        let mut pw = self.server_password.lock().unwrap();
        *pw = None;
    }

    /// Retrieve recent OpenCode stdout/stderr log lines (from memory buffer or temp log file)
    pub fn get_recent_logs(&self) -> Vec<String> {
        let mem_logs = self.recent_logs.lock().unwrap().clone();
        if !mem_logs.is_empty() {
            return mem_logs;
        }
        let log_file_path = std::env::temp_dir().join("opencode-server.log");
        if let Ok(content) = std::fs::read_to_string(&log_file_path) {
            let lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();
            let start = lines.len().saturating_sub(20);
            return lines[start..].to_vec();
        }
        Vec::new()
    }

    /// Get current health status report
    pub async fn get_status(&self) -> OpenCodeHealthStatus {
        let alive = self.is_child_alive();
        let healthy = self.is_healthy().await;

        let err = if !alive && !healthy {
            let last_err = self.last_error.lock().unwrap().clone();
            if last_err.is_some() {
                last_err
            } else {
                let logs = self.recent_logs.lock().unwrap();
                if !logs.is_empty() {
                    Some(logs.last().cloned().unwrap_or_default())
                } else {
                    None
                }
            }
        } else {
            None
        };

        OpenCodeHealthStatus {
            healthy,
            hostname: self.hostname.clone(),
            port: self.port,
            managed: alive,
            error: err,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_async<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn test_opencode_lifecycle_and_security() {
        run_async(async {
            let manager = OpenCodeManager::default();

            // 1. Initial state: not healthy
            assert!(!manager.is_healthy().await, "Initial state should not be healthy");
            assert!(!manager.is_child_alive(), "Initial state should have no alive child");

            // 2. Start OpenCode
            println!("[TEST] Starting OpenCode server via ensure_started...");
            let start_res = manager.ensure_started().await;
            assert!(start_res.is_ok(), "ensure_started failed: {:?}", start_res);
            assert!(manager.is_healthy().await, "Manager should report healthy after startup");
            assert!(manager.is_child_alive(), "Child process should be marked alive");

            let password = manager.get_server_password().expect("Password should be present");
            assert_eq!(password.len(), 32, "Password should be a 32-character hex token");

            // 3. Authenticated vs unauthenticated HTTP verification
            let client = reqwest::Client::new();
            let url = format!("http://{}:{}/path", manager.hostname, manager.port);

            // Unauthenticated request MUST return 401
            let unauth_resp = client.get(&url).send().await.expect("Unauth request failed to send");
            assert_eq!(unauth_resp.status().as_u16(), 401, "Unauthenticated request must return 401");

            // Wrong password request MUST return 401
            let wrong_auth = client.get(&url).basic_auth("opencode", Some("wrong_password")).send().await.expect("Wrong auth failed to send");
            assert_eq!(wrong_auth.status().as_u16(), 401, "Wrong password must return 401");

            // Correct password request MUST return 200
            let auth_resp = client.get(&url).basic_auth("opencode", Some(&password)).send().await.expect("Auth request failed to send");
            assert_eq!(auth_resp.status().as_u16(), 200, "Valid auth must return 200");

            // 4. Repeated startup request should not spawn duplicate process
            println!("[TEST] Verifying repeated ensure_started does not duplicate...");
            let repeat_res = manager.ensure_started().await;
            assert!(repeat_res.is_ok());
            let repeated_password = manager.get_server_password().expect("Password should match");
            assert_eq!(password, repeated_password, "Password should not change on redundant start");

            // 5. Shutdown and port release
            println!("[TEST] Verifying shutdown terminates child process...");
            manager.shutdown();
            assert!(!manager.is_child_alive(), "Child should not be alive after shutdown");

            // Allow socket release
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert!(!manager.is_healthy().await, "Server should not be healthy after shutdown");
        });
    }

    #[test]
    fn test_unexpected_termination_detection() {
        run_async(async {
            let manager = OpenCodeManager::default();

            let start_res = manager.ensure_started().await;
            assert!(start_res.is_ok(), "ensure_started failed: {:?}", start_res);
            assert!(manager.is_child_alive());

            // Simulate external/unexpected kill of the child process
            {
                let mut guard = manager.child.lock().unwrap();
                if let Some(c) = guard.as_mut() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }

            // is_child_alive should detect the exit
            assert!(!manager.is_child_alive(), "Should detect that child is no longer alive");
            assert!(!manager.is_healthy().await, "Should not be healthy after termination");

            // Clean up
            manager.shutdown();
        });
    }
}


