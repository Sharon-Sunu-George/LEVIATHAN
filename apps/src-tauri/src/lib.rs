mod backend;
mod commands;
mod freellmapi;
mod fs_commands;
mod opencode;
mod opencode_client;
mod opencode_types;
mod pty_commands;
mod token;

use commands::AppState;
use pty_commands::PtyState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .manage(PtyState::default())
        .invoke_handler(tauri::generate_handler![
            commands::check_brain_health,
            commands::send_chat_message,
            commands::cancel_chat,
            commands::list_conversations,
            commands::create_conversation,
            commands::get_conversation_messages,
            commands::rename_conversation,
            commands::delete_conversation,
            commands::check_opencode_health,
            commands::ensure_opencode_started,
            commands::stop_opencode,
            commands::select_project_directory,
            commands::list_opencode_models,
            commands::list_ollama_installed_models,
            commands::get_opencode_recent_logs,
            commands::check_hermes_health,
            commands::list_hermes_models,
            commands::start_hermes_gateway,
            commands::list_freellmapi_models,
            commands::list_developer_sessions,
            commands::create_developer_session,
            commands::get_developer_session,
            commands::get_developer_session_messages,
            commands::send_developer_prompt,
            commands::cancel_developer_prompt,
            commands::respond_developer_permission,
            fs_commands::read_dir_tree,
            fs_commands::read_file_content,
            fs_commands::write_file_content,
            fs_commands::create_fs_entry,
            fs_commands::rename_fs_entry,
            fs_commands::delete_fs_entry,
            pty_commands::spawn_terminal_session,
            pty_commands::write_terminal_input,
            pty_commands::resize_terminal_session,
            pty_commands::kill_terminal_session
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            match event {
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                    // Shut down child processes started by LEVIATHAN
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        state.backend.shutdown();
                        state.opencode.shutdown();
                    }
                }
                _ => {}
            }
        });
}
