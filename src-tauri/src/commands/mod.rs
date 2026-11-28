use serde::Serialize;
use tauri::State;

use crate::database::repositories::{AppSettings, ProviderRecord, TransferJobRecord};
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
) -> Result<DirectoryPage, AppError> {
    state
        .fs
        .list_dir(
            &provider_id,
            &directory_id,
            partition_id.as_deref(),
            cursor.as_deref(),
            limit.unwrap_or(100),
            sort_by,
            sort_direction,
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
