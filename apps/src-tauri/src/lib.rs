mod backend;
mod commands;
mod opencode;
mod opencode_client;
mod opencode_types;
mod token;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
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
            commands::list_developer_sessions,
            commands::create_developer_session,
            commands::get_developer_session,
            commands::get_developer_session_messages,
            commands::send_developer_prompt,
            commands::cancel_developer_prompt,
            commands::respond_developer_permission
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
