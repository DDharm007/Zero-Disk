use std::sync::Arc;

use async_trait::async_trait;
use bytes::Bytes;
use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::auth::AuthManager;
use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, ExportFormat, ProviderCapabilities, ProviderType, StorageQuota,
    UploadSession,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

const DEFAULT_API_BASE: &str = "https://www.googleapis.com/drive/v3";
const DEFAULT_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3";
const DEFAULT_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const SHARED_DRIVES_ROOT_ID: &str = "__shared_drives__";
const FILE_FIELDS: &str = "id,name,mimeType,size,modifiedTime,createdTime,parents,trashed,capabilities,md5Checksum,sha256Checksum,driveId,shortcutDetails";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleDriveConfig {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub api_base_url: String,
    pub upload_base_url: String,
    pub token_url: String,
}

impl Default for GoogleDriveConfig {
    fn default() -> Self {
        Self {
            client_id: String::new(),
            client_secret: None,
            api_base_url: DEFAULT_API_BASE.into(),
            upload_base_url: DEFAULT_UPLOAD_BASE.into(),
            token_url: DEFAULT_TOKEN_URL.into(),
        }
    }
}

pub struct GoogleDriveBackend {
    provider_id: String,
    config: GoogleDriveConfig,
    auth: Arc<AuthManager>,
    http: reqwest::Client,
}

impl GoogleDriveBackend {
    pub fn new(
        provider_id: String,
        config: GoogleDriveConfig,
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

    pub async fn fetch_user_email(&self) -> Result<String, AppError> {
        let url = format!("{}/about?fields=user(emailAddress,displayName)", self.config.api_base_url);
        let resp = self
            .send_authed(Method::GET, &url, |req| req)
            .await
            .map_err(AppError::from)?;
        let payload: DriveAboutResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Network(format!("invalid Google Drive user profile: {e}")))?;
        Ok(payload
            .user
            .and_then(|u| u.email_address.or(u.display_name))
            .unwrap_or_else(|| "google-drive-user".into()))
    }

    async fn send_authed<F>(
        &self,
        method: Method,
        url: &str,
        mut configure: F,
    ) -> Result<reqwest::Response, StorageError>
    where
        F: FnMut(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
    {
        let token = self
            .auth
            .get_valid_access_token(
                &self.provider_id,
                &self.config.token_url,
                &self.config.client_id,
                self.config.client_secret.as_deref(),
            )
            .await
            .map_err(map_app_err)?;

        let first = configure(self.http.request(method.clone(), url).bearer_auth(&token))
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;

        if first.status() == reqwest::StatusCode::UNAUTHORIZED {
            let refreshed = self
                .auth
                .refresh_oauth_token(
                    &self.provider_id,
                    &self.config.token_url,
                    &self.config.client_id,
                    self.config.client_secret.as_deref(),
                )
                .await
                .map_err(map_app_err)?;
            let retry = configure(self.http.request(method, url).bearer_auth(&refreshed))
                .send()
                .await
                .map_err(|e| StorageError::Network(e.to_string()))?;
            return ensure_drive_success(retry).await;
        }

        ensure_drive_success(first).await
    }

    fn map_file(&self, f: DriveFile) -> CloudFile {
        let is_shortcut = f.mime_type == "application/vnd.google-apps.shortcut";
        let resolved_mime = if is_shortcut {
            f.shortcut_details
                .as_ref()
                .and_then(|s| s.target_mime_type.clone())
                .unwrap_or_else(|| f.mime_type.clone())
        } else {
            f.mime_type.clone()
        };
        let is_directory = resolved_mime == "application/vnd.google-apps.folder";
        let caps = f.capabilities.unwrap_or_default();
        let (checksum, checksum_algorithm) = if let Some(sha) = f.sha256_checksum {
            (Some(sha), Some("sha256".into()))
        } else if let Some(md5) = f.md5_checksum {
            (Some(md5), Some("md5".into()))
        } else {
            (None, None)
        };
        CloudFile {
            id: f.id,
            provider_id: self.provider_id.clone(),
            name: f.name,
            parent_id: f.parents.and_then(|mut p| if p.is_empty() { None } else { Some(p.remove(0)) }),
            export_formats: workspace_export_formats(&resolved_mime),
            mime_type: resolved_mime,
            size: f.size.and_then(|s| s.parse::<u64>().ok()),
            modified_at: f.modified_time,
            created_at: f.created_time,
            is_directory,
            is_trashed: f.trashed.unwrap_or(false),
            can_read: true,
            can_write: caps.can_edit.unwrap_or(true),
            can_rename: caps.can_rename.unwrap_or(true),
            can_delete: caps.can_trash.or(caps.can_delete).unwrap_or(true),
            can_move: caps.can_move_item_within_drive.unwrap_or(true),
            can_copy: caps.can_copy.unwrap_or(!is_directory),
            is_shared: f.drive_id.is_some(),
            checksum,
            checksum_algorithm,
        }
    }
}

#[async_trait]
impl StorageBackend for GoogleDriveBackend {
    fn provider_type(&self) -> ProviderType {
        ProviderType::GoogleDrive
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            supports_resumable_upload: true,
            supports_range_read: true,
            supports_trash: true,
            supports_restore: true,
            supports_search: true,
            supports_shared_drives: true,
            supports_server_side_copy: true,
            supports_checksums: true,
            supports_pagination: true,
            supports_workspace_export: true,
        }
    }

    async fn get_quota(&self) -> Result<StorageQuota, StorageError> {
        let url = format!("{}/about?fields=storageQuota", self.config.api_base_url);
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let payload: DriveAboutResponse = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        let sq = payload.storage_quota.unwrap_or_default();
        let total = sq.limit.and_then(|s| s.parse::<u64>().ok());
        let used = sq.usage.and_then(|s| s.parse::<u64>().ok());
        let remaining = match (total, used) {
            (Some(t), Some(u)) => Some(t.saturating_sub(u)),
            _ => None,
        };
        Ok(StorageQuota {
            total_bytes: total,
            used_bytes: used,
            remaining_bytes: remaining,
        })
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        if directory_id == SHARED_DRIVES_ROOT_ID {
            let mut url = reqwest::Url::parse(&format!("{}/drives", self.config.api_base_url))
                .map_err(|e| StorageError::Invalid(e.to_string()))?;
            {
                let mut q = url.query_pairs_mut();
                q.append_pair("pageSize", &limit.clamp(1, 100).to_string());
                if let Some(tok) = cursor {
                    q.append_pair("pageToken", tok);
                }
            }
            let resp = self.send_authed(Method::GET, url.as_str(), |r| r).await?;
            let list: DriveSharedDrivesList = resp
                .json()
                .await
                .map_err(|e| StorageError::Provider(e.to_string()))?;
            let items = list
                .drives
                .into_iter()
                .map(|d| CloudFile {
                    id: d.id,
                    provider_id: self.provider_id.clone(),
                    name: d.name,
                    parent_id: Some(SHARED_DRIVES_ROOT_ID.into()),
                    mime_type: "application/vnd.google-apps.folder".into(),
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
                    is_shared: true,
                    checksum: None,
                    checksum_algorithm: None,
                    export_formats: vec![],
                })
                .collect();
            return Ok(DirectoryPage {
                items,
                next_cursor: list.next_page_token,
                total_estimate: None,
            });
        }

        let query = format!("'{}' in parents and trashed = false", escape_drive_query(directory_id));
        let mut url = reqwest::Url::parse(&format!("{}/files", self.config.api_base_url))
            .map_err(|e| StorageError::Invalid(e.to_string()))?;
        {
            let mut qp = url.query_pairs_mut();
            qp.append_pair("q", &query);
            qp.append_pair("pageSize", &limit.clamp(1, 1000).to_string());
            qp.append_pair("fields", &format!("nextPageToken,files({FILE_FIELDS})"));
            qp.append_pair("supportsAllDrives", "true");
            qp.append_pair("includeItemsFromAllDrives", "true");
            if let Some(tok) = cursor {
                qp.append_pair("pageToken", tok);
            }
        }
        let resp = self.send_authed(Method::GET, url.as_str(), |r| r).await?;
        let list: DriveFilesList = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: list.files.into_iter().map(|f| self.map_file(f)).collect(),
            next_cursor: list.next_page_token,
            total_estimate: None,
        })
    }

    async fn list_trash(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let mut url = reqwest::Url::parse(&format!("{}/files", self.config.api_base_url))
            .map_err(|e| StorageError::Invalid(e.to_string()))?;
        {
            let mut qp = url.query_pairs_mut();
            qp.append_pair("q", "trashed = true");
            qp.append_pair("pageSize", &limit.clamp(1, 1000).to_string());
            qp.append_pair("fields", &format!("nextPageToken,files({FILE_FIELDS})"));
            qp.append_pair("supportsAllDrives", "true");
            qp.append_pair("includeItemsFromAllDrives", "true");
            if let Some(tok) = cursor {
                qp.append_pair("pageToken", tok);
            }
        }
        let resp = self.send_authed(Method::GET, url.as_str(), |r| r).await?;
        let list: DriveFilesList = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: list.files.into_iter().map(|f| self.map_file(f)).collect(),
            next_cursor: list.next_page_token,
            total_estimate: None,
        })
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        if item_id == SHARED_DRIVES_ROOT_ID {
            return Ok(CloudFile {
                id: SHARED_DRIVES_ROOT_ID.into(),
                provider_id: self.provider_id.clone(),
                name: "Shared Drives".into(),
                parent_id: None,
                mime_type: "application/vnd.google-apps.folder".into(),
                size: None,
                modified_at: None,
                created_at: None,
                is_directory: true,
                is_trashed: false,
                can_read: true,
                can_write: false,
                can_rename: false,
                can_delete: false,
                can_move: false,
                can_copy: false,
                is_shared: true,
                checksum: None,
                checksum_algorithm: None,
                export_formats: vec![],
            });
        }
        let url = format!(
            "{}/files/{}?fields={}&supportsAllDrives=true",
            self.config.api_base_url,
            urlencoding(item_id),
            FILE_FIELDS
        );
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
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
        let url = format!(
            "{}/files/{}?alt=media&supportsAllDrives=true",
            self.config.api_base_url,
            urlencoding(item_id)
        );
        let end = offset.saturating_add(length as u64).saturating_sub(1);
        let range = format!("bytes={offset}-{end}");
        let resp = self
            .send_authed(Method::GET, &url, |r| r.header("Range", &range))
            .await?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if bytes.len() > length {
            Ok(bytes.slice(..length))
        } else {
            Ok(bytes)
        }
    }

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError> {
        let url = format!(
            "{}/files?fields={}&supportsAllDrives=true",
            self.config.api_base_url, FILE_FIELDS
        );
        let body = serde_json::json!({
            "name": name,
            "mimeType": "application/vnd.google-apps.folder",
            "parents": [parent_id]
        });
        let resp = self
            .send_authed(Method::POST, &url, |r| r.json(&body))
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        let boundary = format!("zerodisk_{}", uuid::Uuid::new_v4().simple());
        let meta_json = serde_json::json!({
            "name": name,
            "parents": [parent_id],
            "mimeType": mime_type
        })
        .to_string();

        let mut payload = Vec::with_capacity(meta_json.len() + data.len() + 256);
        payload.extend_from_slice(format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta_json}\r\n--{boundary}\r\nContent-Type: {mime_type}\r\n\r\n").as_bytes());
        payload.extend_from_slice(&data);
        payload.extend_from_slice(format!("\r\n--{boundary}--").as_bytes());

        let url = format!(
            "{}/files?uploadType=multipart&fields={}&supportsAllDrives=true",
            self.config.upload_base_url, FILE_FIELDS
        );
        let body_bytes = Bytes::from(payload);
        let content_type = format!("multipart/related; boundary={boundary}");
        let resp = self
            .send_authed(Method::POST, &url, |r| {
                r.header("Content-Type", &content_type)
                    .body(body_bytes.clone())
            })
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn start_upload_session(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        let url = format!(
            "{}/files?uploadType=resumable&fields={}&supportsAllDrives=true",
            self.config.upload_base_url, FILE_FIELDS
        );
        let body = serde_json::json!({
            "name": name,
            "parents": [parent_id],
            "mimeType": mime_type
        });
        let resp = self
            .send_authed(Method::POST, &url, |r| {
                let mut req = r
                    .header("X-Upload-Content-Type", mime_type)
                    .json(&body);
                if let Some(total) = total_size {
                    req = req.header("X-Upload-Content-Length", total.to_string());
                }
                req
            })
            .await?;
        let upload_url = resp
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| {
                StorageError::Provider("Google Drive did not return resumable Location URL".into())
            })?
            .to_string();
        Ok(UploadSession {
            session_id: uuid::Uuid::new_v4().to_string(),
            upload_url,
            expires_at: None,
            recommended_chunk_size: 8 * 1024 * 1024,
        })
    }

    async fn upload_session_chunk(
        &self,
        session: &UploadSession,
        offset: u64,
        total_size: Option<u64>,
        chunk: Bytes,
    ) -> Result<Option<CloudFile>, StorageError> {
        if chunk.is_empty() && total_size != Some(0) {
            return Ok(None);
        }
        let range = if chunk.is_empty() && total_size == Some(0) {
            "bytes */0".to_string()
        } else {
            let end = offset + (chunk.len() as u64) - 1;
            let total_part = total_size
                .map(|t| t.to_string())
                .unwrap_or_else(|| "*".into());
            format!("bytes {offset}-{end}/{total_part}")
        };

        let resp = self
            .send_authed(Method::PUT, &session.upload_url, |r| {
                r.header("Content-Range", &range)
                    .header("Content-Length", chunk.len().to_string())
                    .body(chunk.clone())
            })
            .await?;

        if resp.status().as_u16() == 308 {
            return Ok(None);
        }
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(Some(self.map_file(file)))
    }

    async fn abort_upload_session(&self, session: &UploadSession) -> Result<(), StorageError> {
        let _ = self
            .send_authed(Method::DELETE, &session.upload_url, |r| r)
            .await;
        Ok(())
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        let url = format!(
            "{}/files/{}?fields={}&supportsAllDrives=true",
            self.config.api_base_url,
            urlencoding(item_id),
            FILE_FIELDS
        );
        let body = serde_json::json!({ "name": new_name });
        let resp = self
            .send_authed(Method::PATCH, &url, |r| r.json(&body))
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn delete(&self, item_id: &str, permanent: bool) -> Result<(), StorageError> {
        if permanent {
            let url = format!(
                "{}/files/{}?supportsAllDrives=true",
                self.config.api_base_url,
                urlencoding(item_id)
            );
            self.send_authed(Method::DELETE, &url, |r| r).await?;
        } else {
            let url = format!(
                "{}/files/{}?fields=id,trashed&supportsAllDrives=true",
                self.config.api_base_url,
                urlencoding(item_id)
            );
            let body = serde_json::json!({ "trashed": true });
            self.send_authed(Method::PATCH, &url, |r| r.json(&body))
                .await?;
        }
        Ok(())
    }

    async fn restore(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        let url = format!(
            "{}/files/{}?fields={}&supportsAllDrives=true",
            self.config.api_base_url,
            urlencoding(item_id),
            FILE_FIELDS
        );
        let body = serde_json::json!({ "trashed": false });
        let resp = self
            .send_authed(Method::PATCH, &url, |r| r.json(&body))
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        let current = self.get_metadata(item_id).await?;
        let mut url = reqwest::Url::parse(&format!(
            "{}/files/{}",
            self.config.api_base_url,
            urlencoding(item_id)
        ))
        .map_err(|e| StorageError::Invalid(e.to_string()))?;
        {
            let mut qp = url.query_pairs_mut();
            qp.append_pair("addParents", destination_parent_id);
            if let Some(old_parent) = current.parent_id {
                qp.append_pair("removeParents", &old_parent);
            }
            qp.append_pair("fields", FILE_FIELDS);
            qp.append_pair("supportsAllDrives", "true");
        }
        let resp = self
            .send_authed(Method::PATCH, url.as_str(), |r| r.json(&serde_json::json!({})))
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        let url = format!(
            "{}/files/{}/copy?fields={}&supportsAllDrives=true",
            self.config.api_base_url,
            urlencoding(item_id),
            FILE_FIELDS
        );
        let mut body = serde_json::json!({
            "parents": [destination_parent_id]
        });
        if let Some(name) = new_name {
            body["name"] = serde_json::Value::String(name.to_string());
        }
        let resp = self
            .send_authed(Method::POST, &url, |r| r.json(&body))
            .await?;
        let file: DriveFile = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_file(file))
    }

    async fn search(
        &self,
        query: &str,
        scope_folder_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let escaped = escape_drive_query(query);
        let q = match scope_folder_id {
            Some(folder) => format!(
                "name contains '{}' and '{}' in parents and trashed = false",
                escaped,
                escape_drive_query(folder)
            ),
            None => format!("name contains '{}' and trashed = false", escaped),
        };
        let mut url = reqwest::Url::parse(&format!("{}/files", self.config.api_base_url))
            .map_err(|e| StorageError::Invalid(e.to_string()))?;
        {
            let mut qp = url.query_pairs_mut();
            qp.append_pair("q", &q);
            qp.append_pair("pageSize", &limit.clamp(1, 200).to_string());
            qp.append_pair("fields", &format!("nextPageToken,files({FILE_FIELDS})"));
            qp.append_pair("supportsAllDrives", "true");
            qp.append_pair("includeItemsFromAllDrives", "true");
            if let Some(tok) = cursor {
                qp.append_pair("pageToken", tok);
            }
        }
        let resp = self.send_authed(Method::GET, url.as_str(), |r| r).await?;
        let list: DriveFilesList = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: list.files.into_iter().map(|f| self.map_file(f)).collect(),
            next_cursor: list.next_page_token,
            total_estimate: None,
        })
    }

    async fn export_item(
        &self,
        item_id: &str,
        target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        let mut url = reqwest::Url::parse(&format!(
            "{}/files/{}/export",
            self.config.api_base_url,
            urlencoding(item_id)
        ))
        .map_err(|e| StorageError::Invalid(e.to_string()))?;
        url.query_pairs_mut()
            .append_pair("mimeType", target_mime_type);
        let resp = self.send_authed(Method::GET, url.as_str(), |r| r).await?;
        resp.bytes()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))
    }
}

fn workspace_export_formats(mime_type: &str) -> Vec<ExportFormat> {
    match mime_type {
        "application/vnd.google-apps.document" => vec![
            ExportFormat {
                mime_type: "application/pdf".into(),
                label: "PDF Document".into(),
                extension: "pdf".into(),
            },
            ExportFormat {
                mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    .into(),
                label: "Word (.docx)".into(),
                extension: "docx".into(),
            },
            ExportFormat {
                mime_type: "text/plain".into(),
                label: "Plain Text".into(),
                extension: "txt".into(),
            },
        ],
        "application/vnd.google-apps.spreadsheet" => vec![
            ExportFormat {
                mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    .into(),
                label: "Excel (.xlsx)".into(),
                extension: "xlsx".into(),
            },
            ExportFormat {
                mime_type: "text/csv".into(),
                label: "CSV".into(),
                extension: "csv".into(),
            },
            ExportFormat {
                mime_type: "application/pdf".into(),
                label: "PDF Document".into(),
                extension: "pdf".into(),
            },
        ],
        "application/vnd.google-apps.presentation" => vec![
            ExportFormat {
                mime_type: "application/pdf".into(),
                label: "PDF Document".into(),
                extension: "pdf".into(),
            },
            ExportFormat {
                mime_type: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                    .into(),
                label: "PowerPoint (.pptx)".into(),
                extension: "pptx".into(),
            },
        ],
        _ => vec![],
    }
}

async fn ensure_drive_success(resp: reqwest::Response) -> Result<reqwest::Response, StorageError> {
    let status = resp.status();
    if status.is_success() || status.as_u16() == 308 {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    let lower = body.to_lowercase();
    Err(match status.as_u16() {
        401 => StorageError::Unauthorized("Google Drive authorization expired.".into()),
        403 if lower.contains("storagequotaexceeded") => {
            StorageError::QuotaExceeded("Google Drive storage quota exceeded.".into())
        }
        403 if lower.contains("ratelimit") || lower.contains("userratelimitexceeded") => {
            StorageError::RateLimited("Google Drive rate limit exceeded.".into())
        }
        403 => StorageError::Forbidden(format!("Google Drive permission denied: {body}")),
        404 => StorageError::NotFound("Google Drive item not found.".into()),
        409 => StorageError::Conflict("Google Drive conflict occurred.".into()),
        429 => StorageError::RateLimited("Google Drive rate limit exceeded.".into()),
        _ => StorageError::Provider(format!("Google Drive HTTP {status}: {body}")),
    })
}

fn escape_drive_query(input: &str) -> String {
    input.replace('\\', "\\\\").replace('\'', "\\'")
}

fn urlencoding(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

fn map_app_err(err: AppError) -> StorageError {
    match err {
        AppError::Unauthorized(m) => StorageError::Unauthorized(m),
        AppError::Network(m) => StorageError::Network(m),
        other => StorageError::Provider(other.to_string()),
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DriveAboutResponse {
    user: Option<DriveUser>,
    storage_quota: Option<DriveStorageQuota>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveUser {
    email_address: Option<String>,
    display_name: Option<String>,
}

#[derive(Deserialize, Default)]
struct DriveStorageQuota {
    limit: Option<String>,
    usage: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFilesList {
    files: Vec<DriveFile>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveSharedDrivesList {
    drives: Vec<DriveSharedDrive>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct DriveSharedDrive {
    id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFile {
    id: String,
    name: String,
    mime_type: String,
    size: Option<String>,
    modified_time: Option<String>,
    created_time: Option<String>,
    parents: Option<Vec<String>>,
    trashed: Option<bool>,
    capabilities: Option<DriveCapabilities>,
    md5_checksum: Option<String>,
    sha256_checksum: Option<String>,
    drive_id: Option<String>,
    shortcut_details: Option<DriveShortcutDetails>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DriveCapabilities {
    can_edit: Option<bool>,
    can_rename: Option<bool>,
    can_trash: Option<bool>,
    can_delete: Option<bool>,
    can_move_item_within_drive: Option<bool>,
    can_copy: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveShortcutDetails {
    target_mime_type: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::filesystem::service::FilesystemService;
    use crate::security::keyring_store::{MemorySecretStore, SecretStore, StoredCredentials};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn handles_401_token_refresh_list_upload_session_and_workspace_export() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let call_count = Arc::new(AtomicUsize::new(0));
        let counter = call_count.clone();

        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let counter = counter.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let step = counter.fetch_add(1, Ordering::SeqCst);

                    let (status, extra_headers, body) = if first_line.starts_with("POST /token") {
                        (
                            "200 OK",
                            "".to_string(),
                            r#"{"access_token":"refreshed-tok","expires_in":3600}"#.to_string(),
                        )
                    } else if first_line.contains("/files?") && step == 0 {
                        ("401 Unauthorized", "".to_string(), r#"{"error":"expired"}"#.to_string())
                    } else if first_line.starts_with("GET /drive/v3/files?") {
                        (
                            "200 OK",
                            "".to_string(),
                            r#"{"files":[{"id":"doc-1","name":"Notes","mimeType":"application/vnd.google-apps.document","trashed":false}]}"#.to_string(),
                        )
                    } else if first_line.starts_with("GET /drive/v3/files/doc-1/export") {
                        ("200 OK", "".to_string(), "exported-pdf-bytes".to_string())
                    } else if first_line.starts_with("POST /upload/drive/v3/files?uploadType=resumable") {
                        (
                            "200 OK",
                            format!("Location: http://{addr}/upload-session/abc\r\n"),
                            "".to_string(),
                        )
                    } else if first_line.starts_with("PUT /upload-session/abc") {
                        (
                            "200 OK",
                            "".to_string(),
                            r#"{"id":"up-1","name":"data.bin","mimeType":"application/octet-stream","size":"5","trashed":false}"#.to_string(),
                        )
                    } else {
                        ("404 Not Found", "".to_string(), "{}".to_string())
                    };

                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecretStore::default());
        let fs = Arc::new(FilesystemService::new(db.clone()));
        let auth = Arc::new(AuthManager::new(db, secrets.clone(), fs).unwrap());
        secrets
            .set_credentials(
                "gdrive-1",
                &StoredCredentials::OAuth {
                    access_token: "old-tok".into(),
                    refresh_token: Some("refresh-1".into()),
                    expires_at_epoch_secs: Some(chrono::Utc::now().timestamp() + 3600),
                    token_type: "Bearer".into(),
                },
            )
            .unwrap();

        let cfg = GoogleDriveConfig {
            client_id: "cid".into(),
            client_secret: None,
            api_base_url: format!("http://{addr}/drive/v3"),
            upload_base_url: format!("http://{addr}/upload/drive/v3"),
            token_url: format!("http://{addr}/token"),
        };
        let backend = GoogleDriveBackend::new("gdrive-1".into(), cfg, auth, reqwest::Client::new());

        let page = backend.list_dir("root", None, 20).await.unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].export_formats.len(), 3);

        let exported = backend.export_item("doc-1", "application/pdf").await.unwrap();
        assert_eq!(exported.as_ref(), b"exported-pdf-bytes");

        let session = backend
            .start_upload_session("root", "data.bin", "application/octet-stream", Some(5))
            .await
            .unwrap();
        let uploaded = backend
            .upload_session_chunk(&session, 0, Some(5), Bytes::from_static(b"hello"))
            .await
            .unwrap()
            .expect("upload finished");
        assert_eq!(uploaded.id, "up-1");
    }
}
