use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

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
pub async fn open_cloud_portal(app: AppHandle, portal: String) -> Result<(), AppError> {
    let (label, title, raw_url) = match portal.as_str() {
        "google_drive" => (
            "portal-google-drive",
            "ZeroDisk — Google Drive",
            "https://drive.google.com",
        ),
        "onedrive" => (
            "portal-onedrive",
            "ZeroDisk — OneDrive",
            "https://onedrive.live.com",
        ),
        "dropbox" => (
            "portal-dropbox",
            "ZeroDisk — Dropbox",
            "https://www.dropbox.com/home",
        ),
        "terabox" => (
            "portal-terabox",
            "ZeroDisk — TeraBox",
            "https://www.terabox.com/main",
        ),
        _ => return Err(AppError::Invalid("Unsupported cloud portal.".into())),
    };

    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let url = url::Url::parse(raw_url).map_err(|e| AppError::Invalid(e.to_string()))?;
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title(title)
        .inner_size(1180.0, 740.0)
        .min_inner_size(840.0, 560.0)
        .center()
        .build()
        .map_err(|e| AppError::Invalid(format!("Failed to open desktop cloud window: {e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn disconnect_provider(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<(), AppError> {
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
    state
        .fs
        .create_dir(&provider_id, &parent_id, &name, partition_id.as_deref())
        .await
}

#[tauri::command]
pub async fn vfs_rename(
    state: State<'_, AppState>,
    provider_id: String,
    item_id: String,
    new_name: String,
    partition_id: Option<String>,
) -> Result<CloudFile, AppError> {
    state
        .fs
        .rename(&provider_id, &item_id, &new_name, partition_id.as_deref())
        .await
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
        .fs
        .delete(
            &provider_id,
            &item_id,
            permanent.unwrap_or(false),
            partition_id.as_deref(),
        )
        .await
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
    state
        .fs
        .move_item(
            &provider_id,
            &item_id,
            &destination_parent_id,
            partition_id.as_deref(),
        )
        .await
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
    state
        .fs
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
