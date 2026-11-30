use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ProviderType {
    GoogleDrive,
    OneDrive,
    Dropbox,
    Webdav,
    Terabox,
}

impl ProviderType {
    #[allow(dead_code)]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::GoogleDrive => "google_drive",
            Self::OneDrive => "onedrive",
            Self::Dropbox => "dropbox",
            Self::Webdav => "webdav",
            Self::Terabox => "terabox",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportFormat {
    pub mime_type: String,
    pub label: String,
    pub extension: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudFile {
    pub id: String,
    pub provider_id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub mime_type: String,
    pub size: Option<u64>,
    pub modified_at: Option<String>,
    pub created_at: Option<String>,
    pub is_directory: bool,
    pub is_trashed: bool,
    pub can_read: bool,
    pub can_write: bool,
    pub can_rename: bool,
    pub can_delete: bool,
    pub can_move: bool,
    pub can_copy: bool,
    pub is_shared: bool,
    pub checksum: Option<String>,
    pub checksum_algorithm: Option<String>,
    pub export_formats: Vec<ExportFormat>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub supports_resumable_upload: bool,
    pub supports_range_read: bool,
    pub supports_trash: bool,
    pub supports_restore: bool,
    pub supports_search: bool,
    pub supports_shared_drives: bool,
    pub supports_server_side_copy: bool,
    pub supports_checksums: bool,
    pub supports_pagination: bool,
    pub supports_workspace_export: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPage {
    pub items: Vec<CloudFile>,
    pub next_cursor: Option<String>,
    pub total_estimate: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageQuota {
    pub total_bytes: Option<u64>,
    pub used_bytes: Option<u64>,
    pub remaining_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UploadSession {
    pub session_id: String,
    pub upload_url: String,
    pub expires_at: Option<String>,
    pub recommended_chunk_size: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SortField {
    Name,
    Size,
    ModifiedAt,
    MimeType,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPayload {
    pub item: CloudFile,
    pub mime_type: String,
    pub data_base64: String,
    pub total_size: Option<u64>,
    pub truncated: bool,
    pub exported_from_workspace: bool,
}
