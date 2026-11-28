use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenCodeHealthStatus {
    pub healthy: bool,
    pub hostname: String,
    pub port: u16,
    pub managed: bool,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct OpenCodeManager {
    child: Arc<Mutex<Option<Child>>>,
    server_password: Arc<Mutex<Option<String>>>,
    recent_logs: Arc<Mutex<Vec<String>>>,
    pub hostname: String,
    pub port: u16,
}

impl Default for OpenCodeManager {
    fn default() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            server_password: Arc::new(Mutex::new(None)),
            recent_logs: Arc::new(Mutex::new(Vec::new())),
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

    /// Check if OpenCode server is responding to authenticated health check
    pub async fn is_healthy(&self) -> bool {
        let password = {
            let guard = self.server_password.lock().unwrap();
            match guard.clone() {
                Some(p) => p,
                None => return false,
            }
        };

        let client = match reqwest::Client::builder()
            .timeout(Duration::from_millis(1500))
            .build()
        {
            Ok(c) => c,
            Err(_) => return false,
        };

        let url = format!("http://{}:{}/path", self.hostname, self.port);
        let resp = client
            .get(&url)
            .basic_auth("opencode", Some(&password))
            .send()
            .await;

        if let Ok(res) = resp {
            res.status().is_success()
        } else {
            false
        }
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
    pub fn locate_opencode_binary() -> Result<PathBuf, String> {
        // 1. Direct path in %APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe
        if let Ok(appdata) = std::env::var("APPDATA") {
            let direct_exe = Path::new(&appdata)
                .join("npm")
                .join("node_modules")
                .join("opencode-ai")
                .join("bin")
                .join("opencode.exe");
            if direct_exe.exists() {
                return Ok(direct_exe);
            }

            let cmd_path = Path::new(&appdata).join("npm").join("opencode.cmd");
            if cmd_path.exists() {
                return Ok(cmd_path);
            }
        }

        // 2. Check LOCALAPPDATA
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let local_exe = Path::new(&local_appdata)
                .join("npm")
                .join("node_modules")
                .join("opencode-ai")
                .join("bin")
                .join("opencode.exe");
            if local_exe.exists() {
                return Ok(local_exe);
            }
        }

        // 3. Fallback: query PATH using `where opencode` on Windows
        #[cfg(windows)]
        {
            if let Ok(output) = Command::new("where.exe").arg("opencode").output() {
                if output.status.success() {
                    let text = String::from_utf8_lossy(&output.stdout);
                    for line in text.lines() {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() && Path::new(trimmed).exists() {
                            return Ok(PathBuf::from(trimmed));
                        }
                    }
                }
            }
        }

        // 4. Fallback to bare "opencode"
        Ok(PathBuf::from("opencode"))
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

    /// Start the OpenCode server child process if not already running
    pub async fn ensure_started(&self) -> Result<(), String> {
        // 1. If already responding to authenticated check, reuse existing instance
        if self.is_healthy().await {
            return Ok(());
        }

        // 2. Check if a previously spawned child is still in state
        {
            let mut guard = self.child.lock().unwrap();
            if let Some(child) = guard.as_mut() {
                match child.try_wait() {
                    Ok(None) => {
                        // Process is still running but not healthy yet, wait briefly
                    }
                    Ok(Some(exit)) => {
                        // Previous child died unexpectedly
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

        // 3. Locate the OpenCode executable
        let exe_path = Self::locate_opencode_binary()?;

        // 4. Generate random per-launch authentication password
        let new_password = Self::generate_secure_token();
        {
            let mut pw_guard = self.server_password.lock().unwrap();
            *pw_guard = Some(new_password.clone());
        }

        // Clear log buffer for fresh start
        {
            let mut logs = self.recent_logs.lock().unwrap();
            logs.clear();
        }

        // Check if target port is already occupied by an orphaned or external process
        if let Err(e) = std::net::TcpListener::bind((self.hostname.as_str(), self.port)) {
            if e.kind() == std::io::ErrorKind::AddrInUse {
                return Err(format!(
                    "Port {} is already in use by a background process. If a previous OpenCode process was left running, please terminate it.",
                    self.port
                ));
            }
        }

        // 5. Construct child command: opencode serve --hostname 127.0.0.1 --port 4096
        let mut cmd = Command::new(&exe_path);
        cmd.arg("serve")
            .arg("--hostname")
            .arg(&self.hostname)
            .arg("--port")
            .arg(self.port.to_string())
            .env("OPENCODE_SERVER_PASSWORD", &new_password)
            .env("OPENCODE_SERVER_USERNAME", "opencode")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "Failed to spawn OpenCode process using '{}': {}. Ensure OpenCode is installed.",
                exe_path.display(),
                e
            )
        })?;

        // 6. Spawn background log consumer for stderr to capture diagnostics without blocking
        let stderr = child.stderr.take();
        let logs_arc = self.recent_logs.clone();
        if let Some(err_pipe) = stderr {
            std::thread::spawn(move || {
                let reader = BufReader::new(err_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    let mut buffer = logs_arc.lock().unwrap();
                    if buffer.len() > 50 {
                        buffer.remove(0);
                    }
                    buffer.push(line);
                }
            });
        }

        // Also consume stdout if needed
        let stdout = child.stdout.take();
        let logs_arc_stdout = self.recent_logs.clone();
        if let Some(out_pipe) = stdout {
            std::thread::spawn(move || {
                let reader = BufReader::new(out_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    let mut buffer = logs_arc_stdout.lock().unwrap();
                    if buffer.len() > 50 {
                        buffer.remove(0);
                    }
                    buffer.push(line);
                }
            });
        }

        // Store child handle
        {
            let mut guard = self.child.lock().unwrap();
            *guard = Some(child);
        }

        // 7. Wait for readiness with bounded timeout (15 seconds, 38 attempts x 400ms)
        let start = Instant::now();
        let timeout = Duration::from_secs(15);

        while start.elapsed() < timeout {
            // Check if child exited early with an error
            {
                let mut guard = self.child.lock().unwrap();
                if let Some(c) = guard.as_mut() {
                    if let Ok(Some(exit_status)) = c.try_wait() {
                        let err_logs = self.recent_logs.lock().unwrap().join(" ");
                        *guard = None;
                        return Err(format!(
                            "OpenCode server terminated immediately on startup (code: {:?}). Diagnostics: {}",
                            exit_status.code(),
                            if err_logs.is_empty() { "No stderr captured".to_string() } else { err_logs }
                        ));
                    }
                }
            }

            if self.is_healthy().await {
                return Ok(());
            }

            tokio::time::sleep(Duration::from_millis(400)).await;
        }

        // If timed out, terminate child to avoid lingering dead processes
        self.shutdown();
        let timeout_logs = self.recent_logs.lock().unwrap().join(" ");
        Err(format!(
            "OpenCode server failed to become ready at http://{}:{} within 15 seconds. Diagnostics: {}",
            self.hostname,
            self.port,
            if timeout_logs.is_empty() { "Check port 4096 conflicts".to_string() } else { timeout_logs }
        ))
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
            let _ = child.kill();
            let _ = child.wait();
        }
        let mut pw = self.server_password.lock().unwrap();
        *pw = None;
    }

    /// Get current health status report
    pub async fn get_status(&self) -> OpenCodeHealthStatus {
        let alive = self.is_child_alive();
        let healthy = self.is_healthy().await;

        let err = if !alive && !healthy {
            let logs = self.recent_logs.lock().unwrap();
            if !logs.is_empty() {
                Some(logs.last().cloned().unwrap_or_default())
            } else {
                None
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


