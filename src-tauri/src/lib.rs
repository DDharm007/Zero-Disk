mod commands;
mod database;
mod errors;
mod filesystem;
mod identity;
mod state;

use std::sync::Arc;

use database::{DB_FILENAME, Database};
use filesystem::service::FilesystemService;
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
            let db = Arc::new(Database::open(&data_dir.join(DB_FILENAME))?);
            let interrupted = db.recover_interrupted_state()?;
            if interrupted > 0 {
                tracing::warn!(count = interrupted, "marked interrupted transfers as failed");
            }
            let loaded = db.load_or_create_terminal(&data_dir)?;
            let fs = Arc::new(FilesystemService::new(db.clone()));
            tracing::info!(terminal_id = %loaded.terminal_id, "installation identity ready");
            app.manage(AppState {
                data_dir,
                db,
                fs,
                identity: std::sync::Mutex::new(loaded),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ipc_ping,
            commands::get_identity,
            commands::set_display_name,
            commands::get_settings,
            commands::update_settings,
            commands::vfs_get_capabilities,
            commands::vfs_get_quota,
            commands::vfs_list_dir,
            commands::vfs_list_trash,
            commands::vfs_get_metadata,
            commands::vfs_create_dir,
            commands::vfs_rename,
            commands::vfs_delete,
            commands::vfs_restore,
            commands::vfs_move,
            commands::vfs_copy_same_provider,
            commands::vfs_search,
            commands::vfs_read_preview
        ])
        .run(tauri::generate_context!())
        .expect("error while running ZeroDisk");
}
