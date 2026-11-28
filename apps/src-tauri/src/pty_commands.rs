use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyState {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

#[tauri::command]
pub fn spawn_terminal_session(
    session_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    app_handle: AppHandle,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    // Clean up existing session with same ID if present
    {
        let mut map = state.sessions.lock().unwrap();
        if let Some(mut existing) = map.remove(&session_id) {
            let _ = existing.child.kill();
        }
    }

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(4),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let spawn_with_shell = |shell: &str, args: &[&str]| -> Result<Box<dyn portable_pty::Child + Send + Sync>, String> {
        let mut cmd = CommandBuilder::new(shell);
        for a in args {
            cmd.arg(a);
        }
        if !cwd.trim().is_empty() && std::path::Path::new(&cwd).is_dir() {
            cmd.cwd(&cwd);
        }
        pair.slave
            .spawn_command(cmd)
            .map_err(|e| format!("Failed to spawn {}: {}", shell, e))
    };

    let child = if cfg!(windows) {
        spawn_with_shell("powershell.exe", &["-NoLogo"])
            .or_else(|_| spawn_with_shell("cmd.exe", &[]))?
    } else {
        spawn_with_shell("/bin/bash", &[])
            .or_else(|_| spawn_with_shell("/bin/sh", &[]))?
    };

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to take PTY writer: {}", e))?;

    {
        let mut map = state.sessions.lock().unwrap();
        map.insert(
            session_id.clone(),
            PtySession {
                master: pair.master,
                writer,
                child,
            },
        );
    }

    let event_name = format!("terminal-output-{}", session_id);
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app_handle.emit(&event_name, text);
                }
                Err(_) => break,
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn write_terminal_input(
    session_id: String,
    data: String,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    let mut map = state.sessions.lock().unwrap();
    let session = map
        .get_mut(&session_id)
        .ok_or_else(|| format!("Terminal session '{}' not found", session_id))?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Failed to write to PTY: {}", e))?;
    let _ = session.writer.flush();
    Ok(())
}

#[tauri::command]
pub fn resize_terminal_session(
    session_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    let map = state.sessions.lock().unwrap();
    let session = map
        .get(&session_id)
        .ok_or_else(|| format!("Terminal session '{}' not found", session_id))?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(4),
            cols: cols.max(20),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to resize PTY: {}", e))
}

#[tauri::command]
pub fn kill_terminal_session(
    session_id: String,
    state: State<'_, PtyState>,
) -> Result<(), String> {
    let mut map = state.sessions.lock().unwrap();
    if let Some(mut session) = map.remove(&session_id) {
        let _ = session.child.kill();
    }
    Ok(())
}
