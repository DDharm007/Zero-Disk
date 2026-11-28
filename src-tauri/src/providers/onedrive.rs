use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use bytes::Bytes;
use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::auth::AuthManager;
use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

const DEFAULT_GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";
const DEFAULT_TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const SHARED_ROOT_ID: &str = "__shared__";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneDriveConfig {
    pub client_id: String,
    pub graph_base_url: String,
    pub token_url: String,
}

impl Default for OneDriveConfig {
    fn default() -> Self {
        Self {
            client_id: String::new(),
            graph_base_url: DEFAULT_GRAPH_BASE.into(),
            token_url: DEFAULT_TOKEN_URL.into(),
        }
    }
}

pub struct OneDriveBackend {
    provider_id: String,
    config: OneDriveConfig,
    auth: Arc<AuthManager>,
    http: reqwest::Client,
}

impl OneDriveBackend {
    pub fn new(
        provider_id: String,
        config: OneDriveConfig,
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

    pub async fn fetch_user_principal(&self) -> Result<String, AppError> {
        let url = format!("{}/me?$select=userPrincipalName,mail,displayName", self.config.graph_base_url);
        let resp = self
            .send_authed(Method::GET, &url, |r| r)
            .await
            .map_err(AppError::from)?;
        let user: GraphUser = resp
            .json()
            .await
            .map_err(|e| AppError::Network(format!("invalid Microsoft profile response: {e}")))?;
        Ok(user
            .mail
            .or(user.user_principal_name)
            .or(user.display_name)
            .unwrap_or_else(|| "onedrive-user".into()))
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
        let mut refreshed_once = false;
        for attempt in 0..4 {
            let token = self
                .auth
                .get_valid_access_token(
                    &self.provider_id,
                    &self.config.token_url,
                    &self.config.client_id,
                    None,
                )
                .await
                .map_err(map_app_err)?;

            let resp = configure(self.http.request(method.clone(), url).bearer_auth(&token))
                .send()
                .await
                .map_err(|e| StorageError::Network(e.to_string()))?;

            let status = resp.status();
            if status == reqwest::StatusCode::UNAUTHORIZED && !refreshed_once {
                refreshed_once = true;
                self.auth
                    .refresh_oauth_token(
                        &self.provider_id,
                        &self.config.token_url,
                        &self.config.client_id,
                        None,
                    )
                    .await
                    .map_err(map_app_err)?;
                continue;
            }

            if (status.as_u16() == 429 || status.as_u16() == 503) && attempt < 3 {
                let retry_after_secs = resp
                    .headers()
                    .get("Retry-After")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(1 << attempt)
                    .min(30);
                tokio::time::sleep(Duration::from_secs(retry_after_secs)).await;
                continue;
            }

            return ensure_graph_success(resp).await;
        }
        Err(StorageError::RateLimited(
            "Microsoft Graph rate limit persisted after retries.".into(),
        ))
    }

    fn item_endpoint(&self, item_id: &str) -> String {
        if item_id == "root" {
            format!("{}/me/drive/root", self.config.graph_base_url)
        } else {
            format!("{}/me/drive/items/{}", self.config.graph_base_url, urlencoding(item_id))
        }
    }

    fn map_item(&self, item: GraphDriveItem) -> CloudFile {
        let is_dir = item.folder.is_some();
        let mime_type = if is_dir {
            "inode/directory".into()
        } else {
            item.file
                .as_ref()
                .and_then(|f| f.mime_type.clone())
                .unwrap_or_else(|| "application/octet-stream".into())
        };
        let (checksum, checksum_algorithm) = item
            .file
            .as_ref()
            .and_then(|f| f.hashes.as_ref())
            .map(|h| {
                if let Some(sha) = &h.sha256_hash {
                    (Some(sha.to_lowercase()), Some("sha256".into()))
                } else if let Some(qxh) = &h.quick_xor_hash {
                    (Some(qxh.clone()), Some("quickXorHash".into()))
                } else {
                    (None, None)
                }
            })
            .unwrap_or((None, None));

        let parent_id = item.parent_reference.as_ref().and_then(|p| p.id.clone());
        let is_shared = item.remote_item.is_some();
        CloudFile {
            id: item.id,
            provider_id: self.provider_id.clone(),
            name: item.name,
            parent_id,
            mime_type,
            size: item.size,
            modified_at: item.last_modified_date_time,
            created_at: item.created_date_time,
            is_directory: is_dir,
            is_trashed: false,
            can_read: true,
            can_write: true,
            can_rename: true,
            can_delete: true,
            can_move: true,
            can_copy: true,
            is_shared,
            checksum,
            checksum_algorithm,
            export_formats: vec![],
        }
    }
}

#[async_trait]
impl StorageBackend for OneDriveBackend {
    fn provider_type(&self) -> ProviderType {
        ProviderType::OneDrive
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            supports_resumable_upload: true,
            supports_range_read: true,
            supports_trash: false,
            supports_restore: false,
            supports_search: true,
            supports_shared_drives: true,
            supports_server_side_copy: true,
            supports_checksums: true,
            supports_pagination: true,
            supports_workspace_export: false,
        }
    }

    async fn get_quota(&self) -> Result<StorageQuota, StorageError> {
        let url = format!("{}/me/drive?$select=quota", self.config.graph_base_url);
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let drive: GraphDriveResponse = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        let q = drive.quota.unwrap_or_default();
        Ok(StorageQuota {
            total_bytes: q.total,
            used_bytes: q.used,
            remaining_bytes: q.remaining,
        })
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let url = if let Some(next_link) = cursor {
            next_link.to_string()
        } else if directory_id == SHARED_ROOT_ID {
            format!(
                "{}/me/drive/sharedWithMe?$top={}",
                self.config.graph_base_url,
                limit.clamp(1, 200)
            )
        } else {
            format!(
                "{}/children?$top={}",
                self.item_endpoint(directory_id),
                limit.clamp(1, 200)
            )
        };
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let list: GraphChildrenList = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: list.value.into_iter().map(|i| self.map_item(i)).collect(),
            next_cursor: list.next_link,
            total_estimate: None,
        })
    }

    async fn list_trash(
        &self,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        Err(StorageError::Unsupported(
            "Microsoft Graph consumer OneDrive API does not expose a recycle-bin listing endpoint."
                .into(),
        ))
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        if item_id == SHARED_ROOT_ID {
            return Ok(CloudFile {
                id: SHARED_ROOT_ID.into(),
                provider_id: self.provider_id.clone(),
                name: "Shared".into(),
                parent_id: None,
                mime_type: "inode/directory".into(),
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
        let url = self.item_endpoint(item_id);
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_item(item))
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
        let url = format!("{}/content", self.item_endpoint(item_id));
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
        let url = format!("{}/children", self.item_endpoint(parent_id));
        let body = serde_json::json!({
            "name": name,
            "folder": {},
            "@microsoft.graph.conflictBehavior": "fail"
        });
        let resp = self
            .send_authed(Method::POST, &url, |r| r.json(&body))
            .await?;
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_item(item))
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        let url = format!(
            "{}:/{}:/content",
            self.item_endpoint(parent_id),
            urlencoding(name)
        );
        let resp = self
            .send_authed(Method::PUT, &url, |r| {
                r.header("Content-Type", mime_type).body(data.clone())
            })
            .await?;
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_item(item))
    }

    async fn start_upload_session(
        &self,
        parent_id: &str,
        name: &str,
        _mime_type: &str,
        _total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        let url = format!(
            "{}:/{}:/createUploadSession",
            self.item_endpoint(parent_id),
            urlencoding(name)
        );
        let body = serde_json::json!({
            "item": {
                "@microsoft.graph.conflictBehavior": "replace",
                "name": name
            }
        });
        let resp = self
            .send_authed(Method::POST, &url, |r| r.json(&body))
            .await?;
        let session: GraphUploadSession = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(UploadSession {
            session_id: uuid::Uuid::new_v4().to_string(),
            upload_url: session.upload_url,
            expires_at: session.expiration_date_time,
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
        if chunk.is_empty() {
            return Ok(None);
        }
        let total = total_size.ok_or_else(|| {
            StorageError::Invalid("OneDrive upload sessions require a known total file size.".into())
        })?;
        let end = offset + (chunk.len() as u64) - 1;
        let range = format!("bytes {offset}-{end}/{total}");
        let resp = self
            .http
            .put(&session.upload_url)
            .header("Content-Range", &range)
            .header("Content-Length", chunk.len().to_string())
            .body(chunk)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;

        let resp = ensure_graph_success(resp).await?;
        if resp.status() == reqwest::StatusCode::ACCEPTED {
            return Ok(None);
        }
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(Some(self.map_item(item)))
    }

    async fn abort_upload_session(&self, session: &UploadSession) -> Result<(), StorageError> {
        let _ = self.http.delete(&session.upload_url).send().await;
        Ok(())
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        let url = self.item_endpoint(item_id);
        let body = serde_json::json!({ "name": new_name });
        let resp = self
            .send_authed(Method::PATCH, &url, |r| r.json(&body))
            .await?;
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_item(item))
    }

    async fn delete(&self, item_id: &str, _permanent: bool) -> Result<(), StorageError> {
        let url = self.item_endpoint(item_id);
        self.send_authed(Method::DELETE, &url, |r| r).await?;
        Ok(())
    }

    async fn restore(&self, _item_id: &str) -> Result<CloudFile, StorageError> {
        Err(StorageError::Unsupported(
            "OneDrive Graph v1.0 does not expose a trash restore endpoint.".into(),
        ))
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        let url = self.item_endpoint(item_id);
        let body = serde_json::json!({
            "parentReference": { "id": destination_parent_id }
        });
        let resp = self
            .send_authed(Method::PATCH, &url, |r| r.json(&body))
            .await?;
        let item: GraphDriveItem = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(self.map_item(item))
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        let url = format!("{}/copy", self.item_endpoint(item_id));
        let mut body = serde_json::json!({
            "parentReference": { "id": destination_parent_id }
        });
        if let Some(name) = new_name {
            body["name"] = serde_json::Value::String(name.to_string());
        }
        let resp = self
            .send_authed(Method::POST, &url, |r| r.json(&body))
            .await?;
        let monitor_url = resp
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| StorageError::Provider("OneDrive copy missing monitor Location header".into()))?
            .to_string();

        for _ in 0..30 {
            let status_resp = self
                .http
                .get(&monitor_url)
                .send()
                .await
                .map_err(|e| StorageError::Network(e.to_string()))?;
            let monitor: GraphCopyMonitor = status_resp
                .json()
                .await
                .map_err(|e| StorageError::Provider(e.to_string()))?;
            match monitor.status.as_str() {
                "completed" => {
                    let resource_id = monitor.resource_id.ok_or_else(|| {
                        StorageError::Provider("OneDrive copy completed without resourceId".into())
                    })?;
                    return self.get_metadata(&resource_id).await;
                }
                "failed" => {
                    return Err(StorageError::Provider("OneDrive server-side copy failed.".into()));
                }
                _ => tokio::time::sleep(Duration::from_millis(250)).await,
            }
        }
        Err(StorageError::Timeout("OneDrive copy monitor timed out.".into()))
    }

    async fn search(
        &self,
        query: &str,
        scope_folder_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let url = if let Some(next_link) = cursor {
            next_link.to_string()
        } else {
            let base = scope_folder_id
                .map(|id| self.item_endpoint(id))
                .unwrap_or_else(|| format!("{}/me/drive/root", self.config.graph_base_url));
            format!(
                "{}/search(q='{}')?$top={}",
                base,
                urlencoding(&query.replace('\'', "''")),
                limit.clamp(1, 200)
            )
        };
        let resp = self.send_authed(Method::GET, &url, |r| r).await?;
        let list: GraphChildrenList = resp
            .json()
            .await
            .map_err(|e| StorageError::Provider(e.to_string()))?;
        Ok(DirectoryPage {
            items: list.value.into_iter().map(|i| self.map_item(i)).collect(),
            next_cursor: list.next_link,
            total_estimate: None,
        })
    }

    async fn export_item(
        &self,
        _item_id: &str,
        _target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        Err(StorageError::Unsupported(
            "OneDrive does not use Google Workspace exports.".into(),
        ))
    }
}

async fn ensure_graph_success(resp: reqwest::Response) -> Result<reqwest::Response, StorageError> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    Err(match status.as_u16() {
        401 => StorageError::Unauthorized("OneDrive authorization expired.".into()),
        403 => StorageError::Forbidden(format!("OneDrive permission denied: {body}")),
        404 => StorageError::NotFound("OneDrive item not found.".into()),
        409 => StorageError::Conflict("OneDrive item conflict.".into()),
        429 => StorageError::RateLimited("OneDrive rate limit exceeded.".into()),
        507 => StorageError::QuotaExceeded("OneDrive storage quota exceeded.".into()),
        _ => StorageError::Provider(format!("OneDrive HTTP {status}: {body}")),
    })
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphUser {
    user_principal_name: Option<String>,
    mail: Option<String>,
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct GraphDriveResponse {
    quota: Option<GraphQuota>,
}

#[derive(Deserialize, Default)]
struct GraphQuota {
    total: Option<u64>,
    used: Option<u64>,
    remaining: Option<u64>,
}

#[derive(Deserialize)]
struct GraphChildrenList {
    value: Vec<GraphDriveItem>,
    #[serde(rename = "@odata.nextLink")]
    next_link: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphDriveItem {
    id: String,
    name: String,
    size: Option<u64>,
    created_date_time: Option<String>,
    last_modified_date_time: Option<String>,
    folder: Option<serde_json::Value>,
    file: Option<GraphFileFacet>,
    parent_reference: Option<GraphParentRef>,
    remote_item: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphFileFacet {
    mime_type: Option<String>,
    hashes: Option<GraphHashes>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphHashes {
    sha256_hash: Option<String>,
    quick_xor_hash: Option<String>,
}

#[derive(Deserialize)]
struct GraphParentRef {
    id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphUploadSession {
    upload_url: String,
    expiration_date_time: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GraphCopyMonitor {
    status: String,
    resource_id: Option<String>,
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
    async fn retries_on_429_and_completes_upload_session() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();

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

                    let (status, headers, body) = if first_line.starts_with("GET /v1.0/me/drive/root/children") && step == 0 {
                        ("429 Too Many Requests", "Retry-After: 0\r\n".to_string(), r#"{"error":"throttled"}"#.to_string())
                    } else if first_line.starts_with("GET /v1.0/me/drive/root/children") {
                        (
                            "200 OK",
                            "".to_string(),
                            r#"{"value":[{"id":"od-1","name":"Report.pdf","size":42,"file":{"mimeType":"application/pdf","hashes":{"sha256Hash":"AABB"}},"parentReference":{"id":"root"}}]}"#.to_string(),
                        )
                    } else if first_line.contains("/createUploadSession") {
                        (
                            "200 OK",
                            "".to_string(),
                            format!(r#"{{"uploadUrl":"http://{addr}/od-upload/1"}}"#),
                        )
                    } else if first_line.starts_with("PUT /od-upload/1") {
                        (
                            "201 Created",
                            "".to_string(),
                            r#"{"id":"od-up-1","name":"chunk.bin","size":4,"file":{"mimeType":"application/octet-stream"},"parentReference":{"id":"root"}}"#.to_string(),
                        )
                    } else {
                        ("404 Not Found", "".to_string(), "{}".to_string())
                    };

                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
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
                "od-1",
                &StoredCredentials::OAuth {
                    access_token: "tok".into(),
                    refresh_token: Some("ref".into()),
                    expires_at_epoch_secs: Some(chrono::Utc::now().timestamp() + 3600),
                    token_type: "Bearer".into(),
                },
            )
            .unwrap();

        let cfg = OneDriveConfig {
            client_id: "od-client".into(),
            graph_base_url: format!("http://{addr}/v1.0"),
            token_url: format!("http://{addr}/token"),
        };
        let backend = OneDriveBackend::new("od-1".into(), cfg, auth, reqwest::Client::new());

        let page = backend.list_dir("root", None, 20).await.unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].checksum.as_deref(), Some("aabb"));

        let session = backend
            .start_upload_session("root", "chunk.bin", "application/octet-stream", Some(4))
            .await
            .unwrap();
        let file = backend
            .upload_session_chunk(&session, 0, Some(4), Bytes::from_static(b"abcd"))
            .await
            .unwrap()
            .expect("created");
        assert_eq!(file.id, "od-up-1");
    }
}
