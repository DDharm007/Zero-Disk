use serde::Serialize;
use tauri::State;

use crate::errors::AppError;
use crate::identity::{self, TerminalIdentity};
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
    let display_name =
        identity::validate_display_name(&display_name).map_err(AppError::Invalid)?;
    let mut identity = state.identity.lock().map_err(|_| AppError::Lock)?;
    identity.display_name = display_name;
    identity::save(&state.data_dir, &identity)?;
    Ok(identity.clone())
}
