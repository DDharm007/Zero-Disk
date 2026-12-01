use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::errors::AppError;

pub fn open_or_focus_studio_window(app: &AppHandle, tool: Option<&str>) -> Result<(), AppError> {
    let clean_tool = tool.map(str::trim).filter(|s| !s.is_empty());
    let query = match clean_tool {
        Some(t) => format!("index.html?window=studio&tool={t}"),
        None => "index.html?window=studio".to_string(),
    };

    if let Some(existing) = app.get_webview_window("studio") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if let Some(t) = clean_tool {
            let _ = existing.emit("studio://select-tool", t.to_string());
        }
        return Ok(());
    }

    WebviewWindowBuilder::new(app, "studio", WebviewUrl::App(query.into()))
        .title("ZeroDisk Productivity Suite — ZeroPDF · ZeroDoc · ZeroPPT · ZeroGrid")
        .inner_size(1200.0, 780.0)
        .min_inner_size(920.0, 620.0)
        .resizable(true)
        .decorations(false)
        .center()
        .build()
        .map_err(|e| AppError::Invalid(format!("Failed to open Productivity Suite window: {e}")))?;

    Ok(())
}
