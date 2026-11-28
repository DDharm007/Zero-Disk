use serde::Serialize;
use tauri::State;

use crate::database::repositories::AppSettings;
use crate::errors::AppError;
use crate::identity::TerminalIdentity;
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
