mod auth;
mod cache;
mod commands;
mod database;
mod errors;
mod filesystem;
mod identity;
mod partitions;
mod providers;
mod security;
mod state;
mod transfers;

#[cfg(test)]
mod integration_tests;

use std::sync::Arc;

use auth::AuthManager;
use database::{DB_FILENAME, Database};
use filesystem::service::FilesystemService;
use partitions::PartitionManager;
use security::keyring_store::OsKeyringStore;
use state::AppState;
use tauri::{Emitter, Manager, WindowEvent};
use tracing_subscriber::EnvFilter;
use transfers::manager::TransferManager;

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
            let secrets = Arc::new(OsKeyringStore);
            let auth = Arc::new(AuthManager::new(db.clone(), secrets, fs.clone())?);
            if let Err(err) = auth.restore_connected_providers() {
                tracing::warn!(error = %err, "failed to restore one or more cloud providers");
            }
            let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
            let transfers = Arc::new(TransferManager::new(
                db.clone(),
                fs.clone(),
                partitions.clone(),
                Some(app.handle().clone()),
            ));
            tracing::info!(terminal_id = %loaded.terminal_id, "installation identity ready");
            app.manage(AppState {
                data_dir,
                db,
                fs,
                auth,
                partitions,
                transfers,
                identity: std::sync::Mutex::new(loaded),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let active = state.transfers.active_count();
                if active > 0 {
                    api.prevent_close();
                    let _ = window.emit("app://close-requested", active);
                } else {
                    let _ = state.db.checkpoint();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::ipc_ping,
            commands::get_identity,
            commands::set_display_name,
            commands::get_settings,
            commands::update_settings,
            commands::list_provider_catalog,
            commands::list_connected_providers,
            commands::connect_webdav,
            commands::start_oauth_provider,
            commands::disconnect_provider,
            commands::list_partitions,
            commands::create_partition,
            commands::update_partition,
            commands::delete_partition,
            commands::refresh_partition_usage,
            commands::list_transfers,
            commands::enqueue_cross_provider_transfer,
            commands::pick_and_upload_files,
            commands::pick_and_download_file,
            commands::cancel_transfer,
            commands::pause_transfer,
            commands::resume_transfer,
            commands::retry_transfer,
            commands::clear_completed_transfers,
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
            commands::vfs_global_search,
            commands::vfs_read_preview,
            commands::list_favorites,
            commands::add_favorite,
            commands::remove_favorite,
            commands::list_recent_items,
            commands::record_recent_item,
            commands::clear_metadata_cache,
            commands::confirm_app_exit
        ])
        .run(tauri::generate_context!())
        .expect("error while running ZeroDisk");
}
