mod auth;
mod cache;
mod commands;
mod commits;
mod database;
mod errors;
mod filesystem;
mod identity;
mod partitions;
mod productivity;
mod providers;
mod security;
mod state;
mod transfers;

#[cfg(test)]
mod integration_tests;

use std::path::PathBuf;
use std::sync::Arc;

use auth::AuthManager;
use commits::CommitAgent;
use database::{DB_FILENAME, Database};
use filesystem::service::FilesystemService;
use partitions::PartitionManager;
use security::keyring_store::OsKeyringStore;
use serde::{Deserialize, Serialize};
use state::AppState;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, WindowEvent};
use tracing_subscriber::EnvFilter;
use transfers::manager::TransferManager;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowGeometry {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    maximized: bool,
}

fn window_state_path(data_dir: &std::path::Path) -> PathBuf {
    data_dir.join("window_state.json")
}

fn load_window_geometry(data_dir: &std::path::Path) -> Option<WindowGeometry> {
    let raw = std::fs::read_to_string(window_state_path(data_dir)).ok()?;
    let geom: WindowGeometry = serde_json::from_str(&raw).ok()?;
    if geom.width >= 960 && geom.height >= 640 && geom.x > -10_000 && geom.y > -10_000 {
        Some(geom)
    } else {
        None
    }
}

fn save_window_geometry(window: &tauri::Window, data_dir: &std::path::Path) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let mut existing = load_window_geometry(data_dir).unwrap_or(WindowGeometry {
        width: 1200,
        height: 760,
        x: 100,
        y: 100,
        maximized,
    });
    existing.maximized = maximized;
    if !maximized {
        if let Ok(size) = window.outer_size() {
            if size.width >= 960 && size.height >= 640 {
                existing.width = size.width;
                existing.height = size.height;
            }
        }
        if let Ok(pos) = window.outer_position() {
            if pos.x > -10_000 && pos.y > -10_000 {
                existing.x = pos.x;
                existing.y = pos.y;
            }
        }
    }
    if let Ok(json) = serde_json::to_string(&existing) {
        let _ = std::fs::write(window_state_path(data_dir), json);
    }
}

#[cfg(target_os = "windows")]
mod win32_taskbar {
    use std::ffi::c_void;

    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
    const WS_EX_APPWINDOW: isize = 0x0004_0000;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const IMAGE_ICON: u32 = 1;
    const LR_SHARED: u32 = 0x8000;
    const WM_SETICON: u32 = 0x0080;
    const ICON_SMALL: usize = 0;
    const ICON_BIG: usize = 1;
    const GCLP_HICON: i32 = -14;
    const GCLP_HICONSM: i32 = -34;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetWindowLongPtrW(hwnd: *mut c_void, n_index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn LoadImageW(
            h_inst: *mut c_void,
            name: *const u16,
            r#type: u32,
            cx: i32,
            cy: i32,
            fu_load: u32,
        ) -> *mut c_void;
        fn SendMessageW(
            hwnd: *mut c_void,
            msg: u32,
            w_param: usize,
            l_param: isize,
        ) -> isize;
        fn SetClassLongPtrW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> usize;
    }

    pub fn set_app_id() {
        let wide: Vec<u16> = "com.zerodisk.app\0".encode_utf16().collect();
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
        }
    }

    pub fn enforce_taskbar_button_and_icon(hwnd: isize) {
        if hwnd == 0 {
            return;
        }
        let hwnd_ptr = hwnd as *mut c_void;
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE);
            let next_ex_style = (ex_style | WS_EX_APPWINDOW) & !WS_EX_TOOLWINDOW;
            if next_ex_style != ex_style {
                let _ = SetWindowLongPtrW(hwnd_ptr, GWL_EXSTYLE, next_ex_style);
            }
            let _ = SetWindowPos(
                hwnd_ptr,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );

            let hinst = GetModuleHandleW(std::ptr::null());
            if !hinst.is_null() {
                for res_id in [32512usize, 1usize] {
                    let big = LoadImageW(
                        hinst,
                        res_id as *const u16,
                        IMAGE_ICON,
                        256,
                        256,
                        LR_SHARED,
                    );
                    let small = LoadImageW(
                        hinst,
                        res_id as *const u16,
                        IMAGE_ICON,
                        32,
                        32,
                        LR_SHARED,
                    );
                    if !big.is_null() {
                        let _ = SendMessageW(hwnd_ptr, WM_SETICON, ICON_BIG, big as isize);
                        let _ = SetClassLongPtrW(hwnd_ptr, GCLP_HICON, big as isize);
                    }
                    if !small.is_null() {
                        let _ = SendMessageW(hwnd_ptr, WM_SETICON, ICON_SMALL, small as isize);
                        let _ = SetClassLongPtrW(hwnd_ptr, GCLP_HICONSM, small as isize);
                    }
                    if !big.is_null() || !small.is_null() {
                        break;
                    }
                }
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    win32_taskbar::set_app_id();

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
            if let Err(err) = auth.restore_connected_providers(&data_dir) {
                tracing::warn!(error = %err, "failed to restore one or more cloud providers");
            }
            let commits = CommitAgent::new(&data_dir, db.clone(), fs.clone())?;
            commits.set_app_handle(app.handle().clone());
            commits.start_background_worker();
            let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
            let transfers = Arc::new(TransferManager::new(
                db.clone(),
                fs.clone(),
                partitions.clone(),
                Some(app.handle().clone()),
            ));
            tracing::info!(terminal_id = %loaded.terminal_id, "installation identity ready");
            let app_icon = Some(tauri::include_image!("icons/128x128.png").to_owned());
            if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.set_skip_taskbar(false);
                if let Some(icon) = app_icon.clone().or_else(|| app.default_window_icon().cloned()) {
                    let _ = main_win.set_icon(icon);
                }
                #[cfg(target_os = "windows")]
                if let Ok(hwnd) = main_win.hwnd() {
                    win32_taskbar::enforce_taskbar_button_and_icon(hwnd.0 as isize);
                }
                if let Some(geom) = load_window_geometry(&data_dir) {
                    let _ = main_win.set_size(Size::Physical(PhysicalSize::new(geom.width, geom.height)));
                    let _ = main_win.set_position(Position::Physical(PhysicalPosition::new(geom.x, geom.y)));
                    if geom.maximized {
                        let _ = main_win.maximize();
                    }
                }
            }

            let show_item = MenuItemBuilder::with_id("tray_show", "Open ZeroDisk").build(app)?;
            let transfers_item =
                MenuItemBuilder::with_id("tray_transfers", "Transfer Centre").build(app)?;
            let settings_item = MenuItemBuilder::with_id("tray_settings", "Settings").build(app)?;
            let quit_item = MenuItemBuilder::with_id("tray_quit", "Quit ZeroDisk").build(app)?;
            let tray_menu = MenuBuilder::new(app)
                .item(&show_item)
                .item(&transfers_item)
                .item(&settings_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("ZeroDisk — Cloud Filesystem Explorer")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "tray_show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "tray_transfers" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                            let _ = w.emit("app://navigate", "transfers");
                        }
                    }
                    "tray_settings" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                            let _ = w.emit("app://navigate", "settings");
                        }
                    }
                    "tray_quit" => {
                        let state = app.state::<AppState>();
                        let _ = state.db.checkpoint();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });
            if let Some(icon) = app_icon.or_else(|| app.default_window_icon().cloned()) {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            app.manage(AppState {
                data_dir,
                db,
                fs,
                auth,
                commits,
                partitions,
                transfers,
                identity: std::sync::Mutex::new(loaded),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let state = window.state::<AppState>();
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    save_window_geometry(window, &state.data_dir);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    save_window_geometry(window, &state.data_dir);
                    let active = state.transfers.active_count();
                    if active > 0 {
                        api.prevent_close();
                        let _ = window.emit("app://close-requested", active);
                    } else {
                        let _ = state.db.checkpoint();
                    }
                }
                _ => {}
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
            commands::connect_dropbox_token,
            commands::begin_portal_login,
            commands::check_portal_login_status,
            commands::open_cloud_portal,
            commands::connect_cloud_portal,
            commands::show_embedded_portal,
            commands::hide_embedded_portals,
            commands::show_browser_webview,
            commands::navigate_browser_webview,
            commands::browser_webview_action,
            commands::open_browser_window,
            commands::disconnect_provider,
            commands::list_partitions,
            commands::create_partition,
            commands::update_partition,
            commands::delete_partition,
            commands::refresh_partition_usage,
            commands::list_transfers,
            commands::enqueue_cross_provider_transfer,
            commands::pick_and_upload_files,
            commands::upload_local_paths,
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
            commands::vfs_read_file_bytes,
            commands::vfs_write_file_bytes,
            commands::agent_create_dir,
            commands::agent_write_file_bytes,
            commands::agent_rename,
            commands::agent_move,
            commands::agent_copy_same_provider,
            commands::agent_delete,
            commands::get_commit_stats,
            commands::list_commit_ops,
            commands::commit_pending_ops,
            commands::retry_commit_op,
            commands::discard_commit_op,
            commands::clear_committed_ops,
            commands::open_productivity_window,
            commands::exec_powershell,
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
