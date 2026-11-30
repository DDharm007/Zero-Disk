use std::sync::Arc;

use async_trait::async_trait;
use bytes::Bytes;
use reqwest::header::RANGE;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::auth::AuthManager;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

const DROPBOX_API_URL: &str = "https://api.dropboxapi.com/2";
const DROPBOX_CONTENT_URL: &str = "https://content.dropboxapi.com/2";
const DROPBOX_TOKEN_URL: &str = "https://api.dropboxapi.com/oauth2/token";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DropboxConfig {
    pub client_id: String,
    pub client_secret: Option<String>,
}

pub struct DropboxBackend {
    provider_id: String,
    config: DropboxConfig,
    auth: Arc<AuthManager>,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct DropboxAccountResp {
    email: Option<String>,
    name: Option<DropboxName>,
}

#[derive(Deserialize)]
struct DropboxName {
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct DropboxSpaceUsage {
    used: Option<u64>,
    allocation: Option<DropboxAllocation>,
}

#[derive(Deserialize)]
struct DropboxAllocation {
    allocated: Option<u64>,
}

#[derive(Deserialize)]
struct DropboxListResp {
    entries: Vec<DropboxEntry>,
    cursor: Option<String>,
    has_more: Option<bool>,
}

#[derive(Deserialize)]
struct DropboxEntry {
    #[serde(rename = ".tag")]
    tag: String,
    name: String,
    path_display: Option<String>,
    path_lower: Option<String>,
    id: Option<String>,
    size: Option<u64>,
    client_modified: Option<String>,
    server_modified: Option<String>,
    content_hash: Option<String>,
}

#[derive(Deserialize)]
struct DropboxMetaWrapper {
    metadata: DropboxEntry,
}

#[derive(Deserialize)]
struct DropboxSearchResp {
    matches: Vec<DropboxSearchMatch>,
    cursor: Option<String>,
    has_more: Option<bool>,
}

#[derive(Deserialize)]
struct DropboxSearchMatch {
    metadata: DropboxSearchMeta,
}

#[derive(Deserialize)]
struct DropboxSearchMeta {
    metadata: DropboxEntry,
}

impl DropboxBackend {
    pub fn new(
        provider_id: String,
        config: DropboxConfig,
        auth: Arc<AuthManager>,
        http: reqwest::Client,
    ) -> Self {
        Self {
            provider_id,
            config,
            auth,
            http,
        }
    }

    async fn token(&self) -> Result<String, StorageError> {
        self.auth
            .get_valid_access_token(
                &self.provider_id,
                DROPBOX_TOKEN_URL,
                &self.config.client_id,
                self.config.client_secret.as_deref(),
            )
            .await
            .map_err(|e| StorageError::Unauthorized(e.to_string()))
    }

    fn normalize_dir_path(directory_id: &str) -> String {
        if directory_id.is_empty() || directory_id == "root" || directory_id == "/" {
            String::new()
        } else if directory_id.starts_with('/') {
            directory_id.trim_end_matches('/').to_string()
        } else {
            format!("/{}", directory_id.trim_end_matches('/'))
        }
    }

    fn normalize_item_path(item_id: &str) -> String {
        if item_id.starts_with('/') || item_id.starts_with("id:") {
            item_id.to_string()
        } else if item_id == "root" {
            String::new()
        } else {
            format!("/{item_id}")
        }
    }

    fn join_path(parent_id: &str, name: &str) -> String {
        let base = Self::normalize_dir_path(parent_id);
        let clean = name.trim_start_matches('/');
        if base.is_empty() {
            format!("/{clean}")
        } else {
            format!("{base}/{clean}")
        }
    }

    fn to_cloud_file(&self, entry: DropboxEntry) -> CloudFile {
        let is_dir = entry.tag == "folder";
        let path_id = entry
            .path_display
            .clone()
            .or_else(|| entry.path_lower.clone())
            .or_else(|| entry.id.clone())
            .unwrap_or_else(|| format!("/{}", entry.name));
        let parent_id = path_id
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { "root".to_string() } else { p.to_string() });
        let mime_type = if is_dir {
            "inode/directory".to_string()
        } else {
            guess_mime_from_name(&entry.name)
        };
        let modified = entry.server_modified.or(entry.client_modified);
        CloudFile {
            id: path_id,
            provider_id: self.provider_id.clone(),
            name: entry.name,
            parent_id,
            mime_type,
            size: if is_dir { None } else { entry.size },
            modified_at: modified.clone(),
            created_at: modified,
            is_directory: is_dir,
            is_trashed: false,
            can_read: true,
            can_write: true,
            can_rename: true,
            can_delete: true,
            can_move: true,
            can_copy: true,
            is_shared: false,
            checksum: entry.content_hash,
            checksum_algorithm: Some("dropbox-content-hash".into()),
            export_formats: vec![],
        }
    }

    async fn post_json(&self, endpoint: &str, body: Value) -> Result<Value, StorageError> {
        let token = self.token().await?;
        let resp = self
            .http
            .post(format!("{DROPBOX_API_URL}/{endpoint}"))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(StorageError::Unauthorized("Dropbox session expired.".into()));
        }
        if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
            return Err(StorageError::RateLimited("Dropbox rate limit exceeded.".into()));
        }
        if status == reqwest::StatusCode::CONFLICT {
            let txt = resp.text().await.unwrap_or_default();
            if txt.contains("not_found") {
                return Err(StorageError::NotFound(txt));
            }
            return Err(StorageError::Conflict(txt));
        }
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            return Err(StorageError::Provider(format!("Dropbox API HTTP {status}: {txt}")));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| StorageError::Provider(format!("Invalid Dropbox JSON: {e}")))
    }

    pub async fn fetch_user_email(&self) -> Result<String, crate::errors::AppError> {
        let token = self
            .token()
            .await
            .map_err(crate::errors::AppError::from)?;
        let resp = self
            .http
            .post(format!("{DROPBOX_API_URL}/users/get_current_account"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| crate::errors::AppError::Network(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(crate::errors::AppError::Unauthorized(format!(
                "Dropbox account check failed: HTTP {}",
                resp.status()
            )));
        }
        let info: DropboxAccountResp = resp
            .json()
            .await
            .map_err(|e| crate::errors::AppError::Network(e.to_string()))?;
        Ok(info
            .email
            .or_else(|| info.name.and_then(|n| n.display_name))
            .unwrap_or_else(|| "Dropbox Account".into()))
    }
}

fn guess_mime_from_name(name: &str) -> String {
    match name.rsplit('.').next().map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("pdf") => "application/pdf",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("doc") => "application/msword",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("xls") => "application/vnd.ms-excel",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("csv") => "text/csv",
        Some("txt" | "md" | "log" | "ps1") => "text/plain",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("svg") => "image/svg+xml",
        Some("mp4") => "video/mp4",
        Some("mp3") => "audio/mpeg",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
    .into()
}

#[async_trait]
impl StorageBackend for DropboxBackend {
    fn provider_type(&self) -> ProviderType {
        ProviderType::Dropbox
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            supports_resumable_upload: false,
            supports_range_read: true,
            supports_trash: false,
            supports_restore: false,
            supports_search: true,
            supports_shared_drives: false,
            supports_server_side_copy: true,
            supports_checksums: true,
            supports_pagination: true,
            supports_workspace_export: false,
        }
    }

    async fn get_quota(&self) -> Result<StorageQuota, StorageError> {
        let token = self.token().await?;
        let resp = self
            .http
            .post(format!("{DROPBOX_API_URL}/users/get_space_usage"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(StorageError::Provider(format!(
                "Dropbox space usage HTTP {}",
                resp.status()
            )));
        }
        let usage: DropboxSpaceUsage = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        let total = usage.allocation.and_then(|a| a.allocated);
        Ok(StorageQuota {
            total_bytes: total,
            used_bytes: usage.used,
            remaining_bytes: match (total, usage.used) {
                (Some(t), Some(u)) => Some(t.saturating_sub(u)),
                _ => None,
            },
        })
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let val = if let Some(cur) = cursor {
            self.post_json("files/list_folder/continue", json!({ "cursor": cur }))
                .await?
        } else {
            self.post_json(
                "files/list_folder",
                json!({
                    "path": Self::normalize_dir_path(directory_id),
                    "limit": limit.clamp(1, 2000),
                    "include_deleted": false
                }),
            )
            .await?
        };
        let parsed: DropboxListResp =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: parsed
                .entries
                .into_iter()
                .map(|e| self.to_cloud_file(e))
                .collect(),
            next_cursor: if parsed.has_more.unwrap_or(false) {
                parsed.cursor
            } else {
                None
            },
            total_estimate: None,
        })
    }

    async fn list_trash(
        &self,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        Err(StorageError::Unsupported(
            "Dropbox API v2 does not list deleted items via trash view.".into(),
        ))
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        let path = Self::normalize_item_path(item_id);
        if path.is_empty() {
            return Ok(CloudFile {
                id: "root".into(),
                provider_id: self.provider_id.clone(),
                name: "Dropbox".into(),
                parent_id: None,
                mime_type: "inode/directory".into(),
                size: None,
                modified_at: None,
                created_at: None,
                is_directory: true,
                is_trashed: false,
                can_read: true,
                can_write: true,
                can_rename: false,
                can_delete: false,
                can_move: false,
                can_copy: false,
                is_shared: false,
                checksum: None,
                checksum_algorithm: None,
                export_formats: vec![],
            });
        }
        let val = self
            .post_json("files/get_metadata", json!({ "path": path }))
            .await?;
        let entry: DropboxEntry =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(entry))
    }

    async fn read_range(
        &self,
        item_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Bytes, StorageError> {
        if length == 0 {
            return Ok(Bytes::new());
        }
        let token = self.token().await?;
        let path = Self::normalize_item_path(item_id);
        let arg = json!({ "path": path }).to_string();
        let end = offset.saturating_add(length as u64).saturating_sub(1);
        let resp = self
            .http
            .post(format!("{DROPBOX_CONTENT_URL}/files/download"))
            .bearer_auth(token)
            .header("Dropbox-API-Arg", arg)
            .header(RANGE, format!("bytes={offset}-{end}"))
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
            return Ok(Bytes::new());
        }
        if !resp.status().is_success() {
            return Err(StorageError::Provider(format!(
                "Dropbox download HTTP {}",
                resp.status()
            )));
        }
        resp.bytes()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))
    }

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError> {
        let val = self
            .post_json(
                "files/create_folder_v2",
                json!({
                    "path": Self::join_path(parent_id, name),
                    "autorename": false
                }),
            )
            .await?;
        let wrapped: DropboxMetaWrapper =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(DropboxEntry {
            tag: "folder".into(),
            ..wrapped.metadata
        }))
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        _mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        let token = self.token().await?;
        let arg = json!({
            "path": Self::join_path(parent_id, name),
            "mode": "overwrite",
            "autorename": false,
            "mute": true
        })
        .to_string();
        let resp = self
            .http
            .post(format!("{DROPBOX_CONTENT_URL}/files/upload"))
            .bearer_auth(token)
            .header("Dropbox-API-Arg", arg)
            .header("Content-Type", "application/octet-stream")
            .body(data)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if !resp.status().is_success() {
            let txt = resp.text().await.unwrap_or_default();
            return Err(StorageError::Provider(format!(
                "Dropbox upload failed: {txt}"
            )));
        }
        let entry: DropboxEntry = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(DropboxEntry {
            tag: "file".into(),
            ..entry
        }))
    }

    async fn start_upload_session(
        &self,
        _parent_id: &str,
        _name: &str,
        _mime_type: &str,
        _total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        Err(StorageError::Unsupported(
            "Dropbox uses direct chunk streaming.".into(),
        ))
    }

    async fn upload_session_chunk(
        &self,
        _session: &UploadSession,
        _offset: u64,
        _total_size: Option<u64>,
        _chunk: Bytes,
    ) -> Result<Option<CloudFile>, StorageError> {
        Err(StorageError::Unsupported(
            "Dropbox upload session unused.".into(),
        ))
    }

    async fn abort_upload_session(&self, _session: &UploadSession) -> Result<(), StorageError> {
        Ok(())
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        let from_path = Self::normalize_item_path(item_id);
        let parent = from_path
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { "root" } else { p })
            .unwrap_or("root");
        let to_path = Self::join_path(parent, new_name);
        let val = self
            .post_json(
                "files/move_v2",
                json!({ "from_path": from_path, "to_path": to_path, "autorename": false }),
            )
            .await?;
        let wrapped: DropboxMetaWrapper =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(wrapped.metadata))
    }

    async fn delete(&self, item_id: &str, _permanent: bool) -> Result<(), StorageError> {
        let path = Self::normalize_item_path(item_id);
        let _ = self.post_json("files/delete_v2", json!({ "path": path })).await?;
        Ok(())
    }

    async fn restore(&self, _item_id: &str) -> Result<CloudFile, StorageError> {
        Err(StorageError::Unsupported(
            "Restore is not exposed for deleted Dropbox entries.".into(),
        ))
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        let from_path = Self::normalize_item_path(item_id);
        let name = from_path.rsplit('/').next().unwrap_or("item");
        let to_path = Self::join_path(destination_parent_id, name);
        let val = self
            .post_json(
                "files/move_v2",
                json!({ "from_path": from_path, "to_path": to_path, "autorename": false }),
            )
            .await?;
        let wrapped: DropboxMetaWrapper =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(wrapped.metadata))
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        let from_path = Self::normalize_item_path(item_id);
        let name = new_name.unwrap_or_else(|| from_path.rsplit('/').next().unwrap_or("item"));
        let to_path = Self::join_path(destination_parent_id, name);
        let val = self
            .post_json(
                "files/copy_v2",
                json!({ "from_path": from_path, "to_path": to_path, "autorename": true }),
            )
            .await?;
        let wrapped: DropboxMetaWrapper =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.to_cloud_file(wrapped.metadata))
    }

    async fn search(
        &self,
        query: &str,
        scope_folder_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let val = if let Some(cur) = cursor {
            self.post_json("files/search/continue_v2", json!({ "cursor": cur }))
                .await?
        } else {
            let mut options = json!({ "max_results": limit.clamp(1, 100) });
            if let Some(folder) = scope_folder_id {
                let p = Self::normalize_dir_path(folder);
                if !p.is_empty() {
                    options["path"] = Value::String(p);
                }
            }
            self.post_json("files/search_v2", json!({ "query": query, "options": options }))
                .await?
        };
        let parsed: DropboxSearchResp =
            serde_json::from_value(val).map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: parsed
                .matches
                .into_iter()
                .map(|m| self.to_cloud_file(m.metadata.metadata))
                .collect(),
            next_cursor: if parsed.has_more.unwrap_or(false) {
                parsed.cursor
            } else {
                None
            },
            total_estimate: None,
        })
    }

    async fn export_item(
        &self,
        _item_id: &str,
        _target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        Err(StorageError::Unsupported(
            "Dropbox files are downloaded directly without workspace export.".into(),
        ))
    }
}
