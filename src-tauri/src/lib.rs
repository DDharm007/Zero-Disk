mod commands;
mod errors;
mod identity;
mod state;

use state::AppState;
use tauri::Manager;
use tracing_subscriber::EnvFilter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let loaded = identity::load_or_create(&data_dir)?;
            tracing::info!(terminal_id = %loaded.terminal_id, "installation identity ready");
            app.manage(AppState {
                data_dir,
                identity: std::sync::Mutex::new(loaded),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ipc_ping,
            commands::get_identity,
            commands::set_display_name
        ])
        .run(tauri::generate_context!())
        .expect("error while running ZeroDisk");
}
