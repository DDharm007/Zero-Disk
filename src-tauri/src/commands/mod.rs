use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl,
    WebviewWindowBuilder,
};

use crate::database::repositories::{
    AppSettings, FavoriteRecord, ProviderRecord, RecentItemRecord, TransferJobRecord,
};
use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, PreviewPayload, ProviderCapabilities, ProviderType, SortDirection,
    SortField, StorageQuota,
};
use crate::identity::TerminalIdentity;
use crate::partitions::{
    CreatePartitionRequest, PartitionView, UpdatePartitionRequest,
};
use crate::providers::{self, ProviderCatalogEntry};
use crate::security::validation::validate_resource_id;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpcPing {
    pub ok: bool,
    pub service: String,
}

#[tauri::command]
pub fn ipc_ping() -> IpcPing {
    IpcPing {
        ok: true,
        service: "zerodisk-backend".into(),
    }
}

#[tauri::command]
pub fn get_identity(state: State<AppState>) -> Result<TerminalIdentity, AppError> {
    let identity = state.identity.lock().map_err(|_| AppError::Lock)?;
    Ok(identity.clone())
}

#[tauri::command]
pub fn set_display_name(
    state: State<AppState>,
    display_name: String,
) -> Result<TerminalIdentity, AppError> {
    let updated = state
        .db
        .update_terminal_display_name(&state.data_dir, &display_name)?;
    let mut identity = state.identity.lock().map_err(|_| AppError::Lock)?;
    *identity = updated.clone();
    Ok(updated)
}

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Result<AppSettings, AppError> {
    state.db.get_settings()
}

#[tauri::command]
pub fn update_settings(
    state: State<AppState>,
    settings: AppSettings,
) -> Result<AppSettings, AppError> {
    state.db.save_settings(&settings)
}

#[tauri::command]
pub fn list_provider_catalog() -> Vec<ProviderCatalogEntry> {
    providers::provider_catalog()
}

#[tauri::command]
pub fn list_connected_providers(state: State<AppState>) -> Result<Vec<ProviderRecord>, AppError> {
    state.db.list_providers()
}

#[tauri::command]
pub async fn connect_webdav(
    state: State<'_, AppState>,
    server_url: String,
    username: String,
    password: String,
    display_name: Option<String>,
) -> Result<ProviderRecord, AppError> {
    state
        .auth
        .connect_webdav(server_url, username, password, display_name)
        .await
}

#[tauri::command]
pub async fn start_oauth_provider(
    state: State<'_, AppState>,
    provider_type: ProviderType,
    client_id: Option<String>,
    client_secret: Option<String>,
    display_name: Option<String>,
) -> Result<ProviderRecord, AppError> {
    state
        .auth
        .connect_oauth_interactive(provider_type, client_id, client_secret, display_name)
        .await
}

#[tauri::command]
pub async fn connect_dropbox_token(
    state: State<'_, AppState>,
    access_token: String,
    display_name: Option<String>,
) -> Result<ProviderRecord, AppError> {
    state
        .auth
        .connect_dropbox_token(access_token, display_name)
        .await
}

const ALL_PORTAL_LABELS: [&str; 5] = [
    "portal-google-drive",
    "portal-onedrive",
    "portal-dropbox",
    "portal-terabox",
    "zerodisk-web-browser",
];
const BROWSER_WEBVIEW_LABEL: &str = "zerodisk-web-browser";

fn portal_mutex() -> &'static tokio::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn verified_portals() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static SET: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    SET.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

#[cfg(target_os = "windows")]
mod win32_webview {
    use std::ffi::c_void;

    const GWL_STYLE: i32 = -16;
    const WS_CLIPSIBLINGS: isize = 0x0400_0000;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_ASYNCWINDOWPOS: u32 = 0x4000;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn EnumChildWindows(
            hwnd_parent: *mut c_void,
            lp_enum_func: unsafe extern "system" fn(*mut c_void, isize) -> i32,
            l_param: isize,
        ) -> i32;
        fn GetParent(hwnd: *mut c_void) -> *mut c_void;
        fn GetWindowLongPtrW(hwnd: *mut c_void, n_index: i32) -> isize;
        fn SetWindowLongPtrW(hwnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    struct EnumState {
        parent: *mut c_void,
        parent_rect: Rect,
    }

    unsafe extern "system" fn enum_proc(hwnd: *mut c_void, lparam: isize) -> i32 {
        let state = unsafe { &*(lparam as *const EnumState) };
        if unsafe { GetParent(hwnd) } != state.parent {
            return 1;
        }
        let style = unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) };
        if (style & WS_CLIPSIBLINGS) == 0 {
            unsafe {
                SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_CLIPSIBLINGS);
            }
        }
        let mut child_rect = Rect::default();
        if unsafe { IsWindowVisible(hwnd) } != 0
            && unsafe { GetWindowRect(hwnd, &mut child_rect) } != 0
        {
            let parent_w = state.parent_rect.right - state.parent_rect.left;
            let parent_h = state.parent_rect.bottom - state.parent_rect.top;
            let child_w = child_rect.right - child_rect.left;
            let child_h = child_rect.bottom - child_rect.top;
            let is_full_main = (child_rect.left - state.parent_rect.left).abs() <= 4
                && (child_rect.top - state.parent_rect.top).abs() <= 4
                && child_w >= parent_w - 8
                && child_h >= parent_h - 8;
            let insert_after = if is_full_main {
                1usize as *mut c_void // HWND_BOTTOM
            } else {
                std::ptr::null_mut() // HWND_TOP
            };
            unsafe {
                SetWindowPos(
                    hwnd,
                    insert_after,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                );
            }
        }
        1
    }

    pub fn fix_child_zorder(parent: &tauri::Window) {
        if let Ok(hwnd) = parent.hwnd() {
            let parent_ptr = hwnd.0 as *mut c_void;
            let mut parent_rect = Rect::default();
            unsafe {
                let _ = GetWindowRect(parent_ptr, &mut parent_rect);
                let state = EnumState {
                    parent: parent_ptr,
                    parent_rect,
                };
                EnumChildWindows(parent_ptr, enum_proc, &state as *const EnumState as isize);
            }
        }
    }
}

fn find_child_webview(app: &AppHandle, label: &str) -> Option<tauri::Webview> {
    app.get_webview(label).or_else(|| {
        app.get_window("main")
            .and_then(|w| w.webviews().into_iter().find(|wv| wv.label() == label))
    })
}

fn portal_spec(
    portal: &str,
) -> Result<(&'static str, &'static str, &'static str, &'static str, &'static str), AppError> {
    match portal {
        "google_drive" => Ok((
            "portal-google-drive",
            "portal_google_drive",
            "Google Drive",
            "https://accounts.google.com/ServiceLogin?service=wise&continue=https%3A%2F%2Fdrive.google.com%2Fdrive%2Fmy-drive",
            "https://drive.google.com/drive/my-drive",
        )),
        "onedrive" => Ok((
            "portal-onedrive",
            "portal_onedrive",
            "OneDrive",
            "https://onedrive.live.com/login/",
            "https://onedrive.live.com",
        )),
        "dropbox" => Ok((
            "portal-dropbox",
            "portal_dropbox",
            "Dropbox",
            "https://www.dropbox.com/login?cont=https%3A%2F%2Fwww.dropbox.com%2Fhome",
            "https://www.dropbox.com/home",
        )),
        "terabox" => Ok((
            "portal-terabox",
            "portal_terabox",
            "TeraBox",
            "https://www.1024terabox.com/web/login",
            "https://www.1024terabox.com/main",
        )),
        _ => Err(AppError::Invalid("Unsupported cloud portal.".into())),
    }
}

pub fn is_portal_authenticated_url(portal: &str, url: &url::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    match portal {
        "google_drive" => host == "drive.google.com" && path.starts_with("/drive/"),
        "onedrive" => {
            (host.ends_with("onedrive.live.com") || host.ends_with(".sharepoint.com"))
                && !path.starts_with("/login")
                && !path.starts_with("/about")
                && host != "login.live.com"
                && host != "login.microsoftonline.com"
        }
        "dropbox" => {
            (host == "www.dropbox.com" || host == "dropbox.com")
                && (path.starts_with("/home")
                    || path == "/h"
                    || path.starts_with("/h/")
                    || path.starts_with("/work")
                    || path.starts_with("/personal")
                    || path.starts_with("/files")
                    || path.starts_with("/photos")
                    || path.starts_with("/deleted_files")
                    || path.starts_with("/scl/")
                    || path.starts_with("/team")
                    || path.starts_with("/account"))
        }
        "terabox" => {
            (host.ends_with("1024terabox.com")
                || host.ends_with("terabox.com")
                || host.ends_with("terabox.app"))
                && path.starts_with("/main")
                && !path.contains("login")
        }
        _ => false,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortalLoginStatus {
    pub verified: bool,
    pub current_url: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn begin_portal_login(app: AppHandle, portal: String) -> Result<(), AppError> {
    let _guard = portal_mutex().lock().await;
    let (label, _, _, login_url, _) = portal_spec(&portal)?;
    verified_portals()
        .lock()
        .expect("verified portals lock")
        .remove(&portal);
    if let Some(existing) = find_child_webview(&app, label) {
        if let Ok(url) = url::Url::parse(login_url) {
            let _ = existing.navigate(url);
        }
    }
    if let Some(existing_win) = app.get_webview_window(label) {
        let _ = existing_win.close();
    }
    Ok(())
}

#[tauri::command]
pub async fn check_portal_login_status(
    app: AppHandle,
    portal: String,
) -> Result<PortalLoginStatus, AppError> {
    let (label, _, title, _, _) = portal_spec(&portal)?;
    if verified_portals()
        .lock()
        .expect("verified portals lock")
        .contains(&portal)
    {
        return Ok(PortalLoginStatus {
            verified: true,
            current_url: None,
            error: None,
        });
    }

    if let Some(existing) = find_child_webview(&app, label) {
        if let Ok(url) = existing.url() {
            if is_portal_authenticated_url(&portal, &url) {
                verified_portals()
                    .lock()
                    .expect("verified portals lock")
                    .insert(portal);
                return Ok(PortalLoginStatus {
                    verified: true,
                    current_url: Some(url.to_string()),
                    error: None,
                });
            }
            if url.scheme() == "chrome-error" || url.as_str().starts_with("chrome-error://") {
                return Ok(PortalLoginStatus {
                    verified: false,
                    current_url: Some(url.to_string()),
                    error: Some(format!(
                        "Could not reach {title}. Check your connection and try again."
                    )),
                });
            }
            return Ok(PortalLoginStatus {
                verified: false,
                current_url: Some(url.to_string()),
                error: None,
            });
        }
    }

    Ok(PortalLoginStatus {
        verified: false,
        current_url: None,
        error: None,
    })
}

#[tauri::command]
pub async fn open_cloud_portal(app: AppHandle, portal: String) -> Result<(), AppError> {
    let (label, _, title, _, home_url) = portal_spec(&portal)?;
    let window_title = format!("ZeroDisk — {title}");

    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let url = url::Url::parse(home_url).map_err(|e| AppError::Invalid(e.to_string()))?;
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title(&window_title)
        .inner_size(1180.0, 740.0)
        .min_inner_size(840.0, 560.0)
        .center()
        .build()
        .map_err(|e| AppError::Invalid(format!("Failed to open desktop cloud window: {e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn connect_cloud_portal(
    state: State<'_, AppState>,
    portal: String,
) -> Result<ProviderRecord, AppError> {
    let (_, provider_type, title, _, _) = portal_spec(&portal)?;
    let is_verified = verified_portals()
        .lock()
        .expect("verified portals lock")
        .contains(&portal);
    if !is_verified {
        return Err(AppError::Unauthorized(format!(
            "Please sign in to {title} before connecting this cloud drive."
        )));
    }
    let record_id = format!("prov-portal-{portal}");
    let existing = state
        .db
        .list_providers()?
        .into_iter()
        .find(|p| p.provider_type == provider_type || p.id == record_id);
    if let Some(mut record) = existing {
        record.connection_status = "connected".to_string();
        record.root_identifier = portal;
        record.config_json = r#"{"authVerified":true}"#.to_string();
        record.total_bytes = None;
        record.used_bytes = None;
        record.updated_at = chrono::Utc::now().to_rfc3339();
        state.db.upsert_provider(&record)?;
        return Ok(record);
    }

    let now = chrono::Utc::now().to_rfc3339();
    let record = ProviderRecord {
        id: record_id,
        provider_type: provider_type.to_string(),
        display_name: title.to_string(),
        account_identifier: "Direct Cloud Web Session".to_string(),
        connection_status: "connected".to_string(),
        root_identifier: portal,
        config_json: r#"{"authVerified":true}"#.to_string(),
        total_bytes: None,
        used_bytes: None,
        created_at: now.clone(),
        updated_at: now,
    };
    state.db.upsert_provider(&record)?;
    Ok(record)
}

#[tauri::command]
pub async fn show_embedded_portal(
    app: AppHandle,
    portal: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    mode: Option<String>,
) -> Result<(), AppError> {
    let _guard = portal_mutex().lock().await;
    let (label, _, title, login_url, home_url) = portal_spec(&portal)?;
    let target_raw = if mode.as_deref() == Some("login") {
        login_url
    } else {
        home_url
    };
    for other in ALL_PORTAL_LABELS {
        if other != label {
            if let Some(wv) = find_child_webview(&app, other) {
                let _ = wv.hide();
            }
        }
    }

    let clamped_w = width.max(320.0);
    let clamped_h = height.max(200.0);
    let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
    let size = LogicalSize::new(clamped_w, clamped_h);

    if let Some(existing) = find_child_webview(&app, label) {
        let _ = existing.set_position(pos);
        let _ = existing.set_size(size);
        let _ = existing.show();
        let _ = existing.set_focus();
        #[cfg(target_os = "windows")]
        if let Some(main_win) = app.get_window("main") {
            win32_webview::fix_child_zorder(&main_win);
        }
        if mode.as_deref() == Some("login") {
            if let Ok(curr_url) = existing.url() {
                if is_portal_authenticated_url(&portal, &curr_url) {
                    verified_portals()
                        .lock()
                        .expect("verified portals lock")
                        .insert(portal.clone());
                    let _ = app.emit(
                        "portal-auth-verified",
                        serde_json::json!({
                            "portal": portal,
                            "url": curr_url.as_str(),
                        }),
                    );
                }
            }
        }
        return Ok(());
    }
    if let Some(existing_win) = app.get_webview_window(label) {
        let _ = existing_win.unminimize();
        let _ = existing_win.show();
        let _ = existing_win.set_focus();
        return Ok(());
    }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| AppError::Invalid("Main ZeroDisk window not found.".into()))?;
    let url = url::Url::parse(target_raw).map_err(|e| AppError::Invalid(e.to_string()))?;
    let app_handle = app.clone();
    let portal_key = portal.clone();
    let portal_title = title.to_string();
    let builder = tauri::webview::WebviewBuilder::new(label, WebviewUrl::External(url))
        .on_page_load(move |_wv, payload| {
            let loaded = payload.url();
            if is_portal_authenticated_url(&portal_key, loaded) {
                verified_portals()
                    .lock()
                    .expect("verified portals lock")
                    .insert(portal_key.clone());
                let _ = app_handle.emit(
                    "portal-auth-verified",
                    serde_json::json!({
                        "portal": portal_key,
                        "url": loaded.as_str(),
                    }),
                );
            } else if payload.event() == tauri::webview::PageLoadEvent::Finished
                && (loaded.scheme() == "chrome-error"
                    || loaded.as_str().starts_with("chrome-error://"))
            {
                let _ = app_handle.emit(
                    "portal-auth-error",
                    serde_json::json!({
                        "portal": portal_key,
                        "message": format!("Could not reach {portal_title}. Check your connection and try again."),
                    }),
                );
            }
        });
    match main_window.add_child(builder, pos, size) {
        Ok(child) => {
            let _ = child.show();
            let _ = child.set_focus();
            #[cfg(target_os = "windows")]
            win32_webview::fix_child_zorder(&main_window);
            Ok(())
        }
        Err(err) => {
            let msg = err.to_string();
            if msg.contains("already exists") {
                if let Some(existing) = find_child_webview(&app, label) {
                    let _ = existing.set_position(pos);
                    let _ = existing.set_size(size);
                    let _ = existing.show();
                    let _ = existing.set_focus();
                    return Ok(());
                }
            }
            Err(AppError::Invalid(format!("Failed to attach cloud view: {msg}")))
        }
    }
}

#[tauri::command]
pub async fn hide_embedded_portals(app: AppHandle) -> Result<(), AppError> {
    let _guard = portal_mutex().lock().await;
    for label in ALL_PORTAL_LABELS {
        if let Some(wv) = find_child_webview(&app, label) {
            let _ = wv.hide();
        }
    }
    Ok(())
}

fn validate_browser_url(raw: &str) -> Result<url::Url, AppError> {
    let trimmed = raw.trim();
    let normalized = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if !trimmed.contains(' ') && trimmed.contains('.') {
        format!("https://{trimmed}")
    } else {
        format!(
            "https://duckduckgo.com/?q={}",
            url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect::<String>()
        )
    };
    let parsed =
        url::Url::parse(&normalized).map_err(|e| AppError::Invalid(format!("Invalid URL: {e}")))?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err(AppError::Security(
            "Web Browser supports only HTTP and HTTPS URLs.".into(),
        ));
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn show_browser_webview(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<String, AppError> {
    let _guard = portal_mutex().lock().await;
    for label in ALL_PORTAL_LABELS {
        if label != BROWSER_WEBVIEW_LABEL {
            if let Some(wv) = find_child_webview(&app, label) {
                let _ = wv.hide();
            }
        }
    }

    let target_url = validate_browser_url(&url)?;
    let clamped_w = width.max(320.0);
    let clamped_h = height.max(200.0);
    let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
    let size = LogicalSize::new(clamped_w, clamped_h);

    if let Some(existing) = find_child_webview(&app, BROWSER_WEBVIEW_LABEL) {
        let _ = existing.set_position(pos);
        let _ = existing.set_size(size);
        let _ = existing.show();
        let _ = existing.set_focus();
        #[cfg(target_os = "windows")]
        if let Some(main_win) = app.get_window("main") {
            win32_webview::fix_child_zorder(&main_win);
        }
        let current = existing
            .url()
            .map(|u| u.to_string())
            .unwrap_or_else(|_| target_url.to_string());
        return Ok(current);
    }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| AppError::Invalid("Main ZeroDisk window not found.".into()))?;
    let initial_str = target_url.to_string();
    let app_handle = app.clone();
    let builder =
        tauri::webview::WebviewBuilder::new(BROWSER_WEBVIEW_LABEL, WebviewUrl::External(target_url))
            .on_page_load(move |_wv, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Finished {
                    let loaded = payload.url().to_string();
                    if !loaded.starts_with("chrome-error://") {
                        let _ = app_handle.emit("browser://url-changed", loaded);
                    }
                }
            });
    match main_window.add_child(builder, pos, size) {
        Ok(child) => {
            let _ = child.show();
            let _ = child.set_focus();
            #[cfg(target_os = "windows")]
            win32_webview::fix_child_zorder(&main_window);
            Ok(initial_str)
        }
        Err(err) => Err(AppError::Invalid(format!(
            "Failed to open Web Browser: {err}"
        ))),
    }
}

#[tauri::command]
pub async fn open_browser_window(app: AppHandle, url: String) -> Result<String, AppError> {
    let target_url = validate_browser_url(&url)?;
    let resolved = target_url.to_string();
    let label = "zerodisk-browser-window";

    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = existing.navigate(target_url);
        return Ok(resolved);
    }

    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(target_url))
        .title("ZeroDisk Web Browser")
        .inner_size(1160.0, 740.0)
        .min_inner_size(820.0, 560.0)
        .center()
        .build()
        .map_err(|e| AppError::Invalid(format!("Failed to open browser window: {e}")))?;
    Ok(resolved)
}

#[tauri::command]
pub async fn navigate_browser_webview(app: AppHandle, url: String) -> Result<String, AppError> {
    let _guard = portal_mutex().lock().await;
    let target_url = validate_browser_url(&url)?;
    let resolved = target_url.to_string();
    if let Some(existing) = find_child_webview(&app, BROWSER_WEBVIEW_LABEL) {
        existing
            .navigate(target_url)
            .map_err(|e| AppError::Invalid(format!("Failed to navigate Web Browser: {e}")))?;
        let _ = existing.show();
        let _ = existing.set_focus();
        #[cfg(target_os = "windows")]
        if let Some(main_win) = app.get_window("main") {
            win32_webview::fix_child_zorder(&main_win);
        }
        let _ = app.emit("browser://url-changed", resolved.clone());
    }
    Ok(resolved)
}

#[tauri::command]
pub async fn browser_webview_action(app: AppHandle, action: String) -> Result<(), AppError> {
    let _guard = portal_mutex().lock().await;
    if let Some(existing) = find_child_webview(&app, BROWSER_WEBVIEW_LABEL) {
        let js = match action.as_str() {
            "back" => "window.history.back();",
            "forward" => "window.history.forward();",
            "reload" => "window.location.reload();",
            _ => return Err(AppError::Invalid("Unsupported browser action.".into())),
        };
        let _ = existing.eval(js);
    }
    Ok(())
}

#[tauri::command]
pub async fn disconnect_provider(
    app: AppHandle,
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<(), AppError> {
    if let Ok(Some(rec)) = state.db.get_provider(&provider_id) {
        if let Some(portal_key) = rec.provider_type.strip_prefix("portal_") {
            verified_portals()
                .lock()
                .expect("verified portals lock")
                .remove(portal_key);
            if let Ok((label, _, _, _, _)) = portal_spec(portal_key) {
                if let Some(wv) = find_child_webview(&app, label) {
                    let _ = wv.clear_all_browsing_data();
                    let _ = wv.close();
                }
            }
        }
    }
    state.auth.disconnect_provider(&provider_id).await
}

#[tauri::command]
pub fn list_partitions(state: State<AppState>) -> Result<Vec<PartitionView>, AppError> {
    state.partitions.list_partitions()
}

#[tauri::command]
pub async fn create_partition(
    state: State<'_, AppState>,
    request: CreatePartitionRequest,
) -> Result<PartitionView, AppError> {
    state.partitions.create_partition(request).await
}

#[tauri::command]
pub async fn update_partition(
    state: State<'_, AppState>,
    request: UpdatePartitionRequest,
) -> Result<PartitionView, AppError> {
    state.partitions.update_partition(request).await
}

#[tauri::command]
pub fn delete_partition(state: State<AppState>, partition_id: String) -> Result<(), AppError> {
    state.partitions.delete_partition_metadata(&partition_id)
}

#[tauri::command]
pub async fn refresh_partition_usage(
    state: State<'_, AppState>,
    partition_id: String,
) -> Result<PartitionView, AppError> {
    state.partitions.refresh_usage(&partition_id).await
}

#[tauri::command]
pub fn list_transfers(state: State<AppState>) -> Result<Vec<TransferJobRecord>, AppError> {
    state.transfers.list_jobs()
}

#[tauri::command]
pub async fn enqueue_cross_provider_transfer(
    state: State<'_, AppState>,
    source_provider_id: String,
    source_item_id: String,
    source_name: String,
    source_partition_id: Option<String>,
    destination_provider_id: String,
    destination_folder_id: String,
    destination_partition_id: Option<String>,
    is_move: bool,
) -> Result<TransferJobRecord, AppError> {
    state
        .transfers
        .enqueue_cross_provider(
            source_provider_id,
            source_item_id,
            source_name,
            source_partition_id,
            destination_provider_id,
            destination_folder_id,
            destination_partition_id,
            is_move,
        )
        .await
}

#[tauri::command]
pub async fn pick_and_upload_files(
    state: State<'_, AppState>,
    destination_provider_id: String,
    destination_folder_id: String,
    destination_partition_id: Option<String>,
) -> Result<Vec<TransferJobRecord>, AppError> {
    let paths = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("Select files to upload to ZeroDisk cloud storage")
            .pick_files()
    })
    .await
    .map_err(|e| AppError::Invalid(e.to_string()))?;

    let Some(paths) = paths else {
        return Ok(vec![]);
    };
    let mut jobs = Vec::new();
    for path in paths {
        let job = state
            .transfers
            .enqueue_upload_path(
                path,
                destination_provider_id.clone(),
                destination_folder_id.clone(),
                destination_partition_id.clone(),
            )
            .await?;
        jobs.push(job);
    }
    Ok(jobs)
}

#[tauri::command]
pub async fn upload_local_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
    destination_provider_id: String,
    destination_folder_id: String,
    destination_partition_id: Option<String>,
) -> Result<Vec<TransferJobRecord>, AppError> {
    let mut jobs = Vec::new();
    for raw_path in paths {
        let path = std::path::PathBuf::from(&raw_path);
        if !path.is_file() {
            continue;
        }
        let job = state
            .transfers
            .enqueue_upload_path(
                path,
                destination_provider_id.clone(),
                destination_folder_id.clone(),
                destination_partition_id.clone(),
            )
            .await?;
        jobs.push(job);
    }
    Ok(jobs)
}

#[tauri::command]
pub async fn pick_and_download_file(
    state: State<'_, AppState>,
    source_provider_id: String,
    source_item_id: String,
    source_name: String,
) -> Result<Option<TransferJobRecord>, AppError> {
    let default_name = source_name.clone();
    let save_path = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Save cloud file to local computer")
            .set_file_name(&default_name)
            .save_file()
    })
    .await
    .map_err(|e| AppError::Invalid(e.to_string()))?;

    let Some(save_path) = save_path else {
        return Ok(None);
    };
    let job = state
        .transfers
        .enqueue_download_path(source_provider_id, source_item_id, source_name, save_path)
        .await?;
    Ok(Some(job))
}

#[tauri::command]
pub fn cancel_transfer(state: State<AppState>, job_id: String) -> Result<(), AppError> {
    state.transfers.cancel_job(&job_id)
}

#[tauri::command]
pub fn pause_transfer(state: State<AppState>, job_id: String) -> Result<(), AppError> {
    state.transfers.pause_job(&job_id)
}

#[tauri::command]
pub fn resume_transfer(state: State<AppState>, job_id: String) -> Result<(), AppError> {
    state.transfers.resume_job(&job_id)
}

#[tauri::command]
pub async fn retry_transfer(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<TransferJobRecord, AppError> {
    state.transfers.retry_job(&job_id).await
}

#[tauri::command]
pub fn clear_completed_transfers(state: State<AppState>) -> Result<usize, AppError> {
    state.transfers.clear_completed()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedSearchProvider {
    pub provider_id: String,
    pub display_name: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchResult {
    pub items: Vec<CloudFile>,
    pub skipped_providers: Vec<SkippedSearchProvider>,
}

#[tauri::command]
pub fn list_favorites(state: State<AppState>) -> Result<Vec<FavoriteRecord>, AppError> {
    state.db.list_favorites()
}

#[tauri::command]
pub fn add_favorite(
    state: State<AppState>,
    provider_id: String,
    remote_item_id: String,
    display_name: String,
    is_directory: bool,
    parent_id: Option<String>,
) -> Result<FavoriteRecord, AppError> {
    let fav = FavoriteRecord {
        id: format!("fav-{}", uuid::Uuid::new_v4().simple()),
        provider_id,
        remote_item_id,
        display_name,
        is_directory,
        parent_id,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    state.db.add_favorite(&fav)?;
    Ok(fav)
}

#[tauri::command]
pub fn remove_favorite(
    state: State<AppState>,
    provider_id: String,
    remote_item_id: String,
) -> Result<(), AppError> {
    state.db.remove_favorite(&provider_id, &remote_item_id)
}

#[tauri::command]
pub fn list_recent_items(
    state: State<AppState>,
    limit: Option<usize>,
) -> Result<Vec<RecentItemRecord>, AppError> {
    state.db.list_recent_items(limit.unwrap_or(50).clamp(1, 100))
}

#[tauri::command]
pub fn record_recent_item(
    state: State<AppState>,
    provider_id: String,
    remote_item_id: String,
    display_name: String,
    mime_type: String,
    is_directory: bool,
    parent_id: Option<String>,
) -> Result<(), AppError> {
    state.db.record_recent_item(
        &provider_id,
        &remote_item_id,
        &display_name,
        &mime_type,
        is_directory,
        parent_id.as_deref(),
    )
}

#[tauri::command]
pub async fn vfs_global_search(
    state: State<'_, AppState>,
    query: String,
    limit_per_provider: Option<usize>,
) -> Result<GlobalSearchResult, AppError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::Invalid("Search query cannot be empty.".into()));
    }
    let providers = state.db.list_providers()?;
    let limit = limit_per_provider.unwrap_or(50).clamp(1, 100);
    let mut items = Vec::new();
    let mut skipped_providers = Vec::new();

    for p in providers {
        match state.fs.get_capabilities(&p.id) {
            Ok(caps) if caps.supports_search => {
                match state.fs.search(&p.id, trimmed, None, None, None, limit).await {
                    Ok(page) => items.extend(page.items),
                    Err(err) => skipped_providers.push(SkippedSearchProvider {
                        provider_id: p.id,
                        display_name: p.display_name,
                        reason: err.to_string(),
                    }),
                }
            }
            Ok(_) => skipped_providers.push(SkippedSearchProvider {
                provider_id: p.id,
                display_name: p.display_name,
                reason: "Provider does not expose a remote search API.".into(),
            }),
            Err(err) => skipped_providers.push(SkippedSearchProvider {
                provider_id: p.id,
                display_name: p.display_name,
                reason: err.to_string(),
            }),
        }
    }

    Ok(GlobalSearchResult {
        items,
        skipped_providers,
    })
}

#[tauri::command]
pub fn clear_metadata_cache(state: State<AppState>) {
    state.fs.clear_cache();
}

#[tauri::command]
pub fn confirm_app_exit(app: tauri::AppHandle, state: State<AppState>) {
    state.transfers.cancel_all_active();
    let _ = state.db.checkpoint();
    app.exit(0);
}

#[tauri::command]
pub fn vfs_get_capabilities(
    state: State<AppState>,
    provider_id: String,
) -> Result<ProviderCapabilities, AppError> {
    state.fs.get_capabilities(&provider_id)
}

#[tauri::command]
pub async fn vfs_get_quota(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<StorageQuota, AppError> {
    state.fs.get_quota(&provider_id).await
}

#[tauri::command]
pub async fn vfs_list_dir(
    state: State<'_, AppState>,
    provider_id: String,
    directory_id: String,
    partition_id: Option<String>,
    cursor: Option<String>,
    limit: Option<usize>,
    sort_by: Option<SortField>,
    sort_direction: Option<SortDirection>,
    force_refresh: Option<bool>,
) -> Result<DirectoryPage, AppError> {
    let provider_id = validate_resource_id(&provider_id, "providerId")?;
    let directory_id = validate_resource_id(&directory_id, "directoryId")?;
    state
        .fs
        .list_dir_with_refresh(
            &provider_id,
            &directory_id,
            partition_id.as_deref(),
            cursor.as_deref(),
            limit.unwrap_or(100),
            sort_by,
            sort_direction,
            force_refresh.unwrap_or(false),
        )
        .await
}

#[tauri::command]
pub async fn vfs_list_trash(
    state: State<'_, AppState>,
    provider_id: String,
    cursor: Option<String>,
    limit: Option<usize>,
) -> Result<DirectoryPage, AppError> {
    state
        .fs
        .list_trash(&provider_id, cursor.as_deref(), limit.unwrap_or(100))
        .await
}

#[tauri::command]
pub async fn vfs_get_metadata(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    state
        .fs
        .get_metadata(&provider_id, &item_id, partition_id.as_deref())
        .await
}

#[tauri::command]
pub async fn vfs_create_dir(
    state: State<'_, AppState>,
    provider_id: String,
    parent_id: String,
    name: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    let res = state
        .commits
        .create_dir(&provider_id, &parent_id, &name, partition_id.as_deref())
        .await?;
    res.item.ok_or_else(|| {
        AppError::Invalid("Folder creation was staged; use Commit All or Agent mode.".into())
    })
}

#[tauri::command]
pub async fn vfs_rename(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    new_name: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    let res = state
        .commits
        .rename(&provider_id, &item_id, &new_name, partition_id.as_deref())
        .await?;
    res.item.ok_or_else(|| {
        AppError::Invalid("Rename was staged; use Commit All or Agent mode.".into())
    })
}

#[tauri::command]
pub async fn vfs_delete(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    permanent: Option<bool>,
    partition_id: Option<String>,
) -> Result<(), AppError> {
    state
        .commits
        .delete(
            &provider_id,
            &item_id,
            permanent.unwrap_or(false),
            partition_id.as_deref(),
        )
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn vfs_restore(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
) -> Result<CloudFile, AppError> {
    state.fs.restore(&provider_id, &item_id).await
}

#[tauri::command]
pub async fn vfs_move(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    destination_parent_id: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    let res = state
        .commits
        .move_item(
            &provider_id,
            &item_id,
            &destination_parent_id,
            partition_id.as_deref(),
        )
        .await?;
    res.item.ok_or_else(|| {
        AppError::Invalid("Move was staged; use Commit All or Agent mode.".into())
    })
}

#[tauri::command]
pub async fn vfs_copy_same_provider(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    destination_parent_id: String,
    new_name: Option<String>,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    let res = state
        .commits
        .copy_same_provider(
            &provider_id,
            &item_id,
            &destination_parent_id,
            new_name.as_deref(),
            partition_id.as_deref(),
        )
        .await?;
    res.item.ok_or_else(|| {
        AppError::Invalid("Copy was staged; use Commit All or Agent mode.".into())
    })
}

#[tauri::command]
pub async fn vfs_search(
    state: State<'_, AppState>,
    provider_id: String,
    query: String,
    scope_folder_id: Option<String>,
    partition_id: Option<String>,
    cursor: Option<String>,
    limit: Option<usize>,
) -> Result<DirectoryPage, AppError> {
    state
        .fs
        .search(
            &provider_id,
            &query,
            scope_folder_id.as_deref(),
            partition_id.as_deref(),
            cursor.as_deref(),
            limit.unwrap_or(100),
        )
        .await
}

#[tauri::command]
pub async fn vfs_read_preview(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    partition_id: Option<String>,
    max_bytes: Option<usize>,
    export_mime: Option<String>,
) -> Result<PreviewPayload, AppError> {
    state
        .fs
        .read_preview(
            &provider_id,
            &item_id,
            partition_id.as_deref(),
            max_bytes,
            export_mime.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn vfs_read_file_bytes(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    partition_id: Option<String>,
) -> Result<PreviewPayload, AppError> {
    let provider_id = validate_resource_id(&provider_id, "providerId")?;
    let item_id = validate_resource_id(&item_id, "itemId")?;
    state
        .fs
        .read_file_bytes(&provider_id, &item_id, partition_id.as_deref())
        .await
}

#[tauri::command]
pub async fn vfs_write_file_bytes(
    state: State<'_, AppState>,
    provider_id: String,
    parent_id: String,
    existing_item_id: Option<String>,
    name: String,
    mime_type: String,
    data_base64: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    use base64::Engine;
    let provider_id = validate_resource_id(&provider_id, "providerId")?;
    let parent_id = validate_resource_id(&parent_id, "parentId")?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| AppError::Invalid(format!("Invalid file data encoding: {e}")))?;
    let res = state
        .commits
        .write_file_bytes(
            &provider_id,
            &parent_id,
            existing_item_id.as_deref(),
            &name,
            &mime_type,
            bytes::Bytes::from(decoded),
            partition_id.as_deref(),
        )
        .await?;
    res.item.ok_or_else(|| {
        AppError::Invalid("File write was staged; use Commit All or Agent mode.".into())
    })
}

#[tauri::command]
pub async fn agent_create_dir(
    state: State<'_, AppState>,
    provider_id: String,
    parent_id: String,
    name: String,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    state
        .commits
        .create_dir(&provider_id, &parent_id, &name, partition_id.as_deref())
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_write_file_bytes(
    state: State<'_, AppState>,
    provider_id: String,
    parent_id: String,
    existing_item_id: Option<String>,
    name: String,
    mime_type: String,
    data_base64: String,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    use base64::Engine;
    let provider_id = validate_resource_id(&provider_id, "providerId")?;
    let parent_id = validate_resource_id(&parent_id, "parentId")?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| AppError::Invalid(format!("Invalid file data encoding: {e}")))?;
    state
        .commits
        .write_file_bytes(
            &provider_id,
            &parent_id,
            existing_item_id.as_deref(),
            &name,
            &mime_type,
            bytes::Bytes::from(decoded),
            partition_id.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn agent_rename(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    new_name: String,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    state
        .commits
        .rename(&provider_id, &item_id, &new_name, partition_id.as_deref())
        .await
}

#[tauri::command]
pub async fn agent_move(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    destination_parent_id: String,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    state
        .commits
        .move_item(
            &provider_id,
            &item_id,
            &destination_parent_id,
            partition_id.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn agent_copy_same_provider(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    destination_parent_id: String,
    new_name: Option<String>,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    state
        .commits
        .copy_same_provider(
            &provider_id,
            &item_id,
            &destination_parent_id,
            new_name.as_deref(),
            partition_id.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn agent_delete(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    permanent: Option<bool>,
    partition_id: Option<String>,
) -> Result<crate::commits::AgentMutationResult, AppError> {
    state
        .commits
        .delete(
            &provider_id,
            &item_id,
            permanent.unwrap_or(false),
            partition_id.as_deref(),
        )
        .await
}

#[tauri::command]
pub fn get_commit_stats(
    state: State<AppState>,
    provider_id: Option<String>,
) -> Result<crate::commits::CommitStats, AppError> {
    state.commits.stats(provider_id.as_deref())
}

#[tauri::command]
pub fn list_commit_ops(
    state: State<AppState>,
    provider_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<crate::database::repositories::CommitOpRecord>, AppError> {
    state
        .commits
        .list_ops(provider_id.as_deref(), limit.unwrap_or(100))
}

#[tauri::command]
pub async fn commit_pending_ops(
    state: State<'_, AppState>,
    provider_id: Option<String>,
) -> Result<crate::commits::CommitBatchReport, AppError> {
    state.commits.commit_pending(provider_id.as_deref()).await
}

#[tauri::command]
pub async fn retry_commit_op(
    state: State<'_, AppState>,
    op_id: String,
) -> Result<crate::database::repositories::CommitOpRecord, AppError> {
    state.commits.retry_op(&op_id).await
}

#[tauri::command]
pub fn discard_commit_op(state: State<AppState>, op_id: String) -> Result<(), AppError> {
    state.commits.discard_op(&op_id)
}

#[tauri::command]
pub fn clear_committed_ops(
    state: State<AppState>,
    provider_id: Option<String>,
) -> Result<usize, AppError> {
    state.commits.clear_committed(provider_id.as_deref())
}

#[tauri::command]
pub async fn open_productivity_window(
    app: AppHandle,
    tool: Option<String>,
) -> Result<(), AppError> {
    crate::productivity::open_or_focus_studio_window(&app, tool.as_deref())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerShellResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub cwd: String,
}

#[tauri::command]
pub async fn exec_powershell(
    command: String,
    cwd: Option<String>,
) -> Result<PowerShellResult, AppError> {
    let resolved_cwd = cwd
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_dir())
        })
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from(".")));

    let marker = "__ZDCWD__";
    let script = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; {command}; Write-Output ('{marker}' + (Get-Location).Path)"
    );

    let cwd_clone = resolved_cwd.clone();
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        tokio::task::spawn_blocking(move || {
            let mut cmd = std::process::Command::new(if cfg!(target_os = "windows") {
                "powershell.exe"
            } else {
                "pwsh"
            });
            cmd.args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &script,
            ])
            .current_dir(&cwd_clone);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            cmd.output()
        }),
    )
    .await
    .map_err(|_| AppError::Network("PowerShell command timed out after 60 seconds.".into()))?
    .map_err(|e| AppError::Invalid(format!("PowerShell worker failed: {e}")))?
    .map_err(|e| AppError::Invalid(format!("Failed to launch PowerShell: {e}")))?;

    let raw_out = String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n");
    let stderr = String::from_utf8_lossy(&output.stderr).trim_end().to_string();
    let mut final_cwd = resolved_cwd.to_string_lossy().to_string();
    let mut lines: Vec<&str> = raw_out.split('\n').collect();
    if let Some(pos) = lines.iter().rposition(|l| l.starts_with(marker)) {
        final_cwd = lines[pos].trim_start_matches(marker).trim().to_string();
        lines.remove(pos);
    }
    let stdout = lines.join("\n").trim_end().to_string();

    Ok(PowerShellResult {
        stdout,
        stderr,
        exit_code: output.status.code().unwrap_or(-1),
        cwd: final_cwd,
    })
}

#[cfg(test)]
mod tests {
    use super::is_portal_authenticated_url;

    #[test]
    fn portal_auth_url_detection_rejects_login_and_error_pages() {
        let err_page = url::Url::parse("chrome-error://chromewebdata/").unwrap();
        assert!(!is_portal_authenticated_url("terabox", &err_page));

        let g_login = url::Url::parse("https://accounts.google.com/ServiceLogin").unwrap();
        let g_ok = url::Url::parse("https://drive.google.com/drive/u/0/my-drive").unwrap();
        assert!(!is_portal_authenticated_url("google_drive", &g_login));
        assert!(is_portal_authenticated_url("google_drive", &g_ok));

        let o_login = url::Url::parse("https://login.live.com/login.srf").unwrap();
        let o_about = url::Url::parse("https://onedrive.live.com/login/").unwrap();
        let o_ok = url::Url::parse("https://onedrive.live.com/?id=root&cid=1234").unwrap();
        assert!(!is_portal_authenticated_url("onedrive", &o_login));
        assert!(!is_portal_authenticated_url("onedrive", &o_about));
        assert!(is_portal_authenticated_url("onedrive", &o_ok));

        let d_root = url::Url::parse("https://www.dropbox.com/").unwrap();
        let d_login = url::Url::parse("https://www.dropbox.com/login").unwrap();
        let d_ok = url::Url::parse("https://www.dropbox.com/home").unwrap();
        let d_ok_h = url::Url::parse("https://www.dropbox.com/h").unwrap();
        let d_ok_scl = url::Url::parse("https://www.dropbox.com/scl/fi/abc").unwrap();
        assert!(!is_portal_authenticated_url("dropbox", &d_root));
        assert!(!is_portal_authenticated_url("dropbox", &d_login));
        assert!(is_portal_authenticated_url("dropbox", &d_ok));
        assert!(is_portal_authenticated_url("dropbox", &d_ok_h));
        assert!(is_portal_authenticated_url("dropbox", &d_ok_scl));

        let t_login = url::Url::parse("https://www.1024terabox.com/web/login").unwrap();
        let t_ok = url::Url::parse("https://www.1024terabox.com/main").unwrap();
        assert!(!is_portal_authenticated_url("terabox", &t_login));
        assert!(is_portal_authenticated_url("terabox", &t_ok));
    }
}
