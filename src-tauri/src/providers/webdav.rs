use async_trait::async_trait;
use bytes::Bytes;
use quick_xml::Reader;
use quick_xml::events::Event;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};
use crate::filesystem::traits::{BoxChunkStream, StorageBackend, StorageError};

const MAX_XML_BYTES: usize = 8 * 1024 * 1024;
const PROPFIND_BODY: &str = r#"<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:creationdate/>
    <D:getcontenttype/>
    <D:getetag/>
    <D:resourcetype/>
    <D:quota-available-bytes/>
    <D:quota-used-bytes/>
  </D:prop>
</D:propfind>"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub base_url: String,
}

impl WebDavConfig {
    pub fn validated(raw_url: String) -> Result<Self, AppError> {
        let trimmed = raw_url.trim();
        let mut parsed = Url::parse(trimmed)
            .map_err(|e| AppError::Invalid(format!("Invalid WebDAV URL: {e}")))?;

        let host = parsed
            .host_str()
            .ok_or_else(|| AppError::Invalid("WebDAV URL must include a host.".into()))?;
        let is_loopback = host == "localhost" || host == "127.0.0.1" || host == "::1";
        if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
            return Err(AppError::Security(
                "WebDAV connections must use HTTPS (HTTP is allowed only for localhost loopback tests)."
                    .into(),
            ));
        }

        if !parsed.username().is_empty() || parsed.password().is_some() {
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
        }
        let mut normalized = parsed.to_string();
        while normalized.ends_with('/') {
            normalized.pop();
        }
        Ok(Self {
            base_url: normalized,
        })
    }

    pub fn host_label(&self) -> String {
        Url::parse(&self.base_url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| self.base_url.clone())
    }
}

pub struct WebDavBackend {
    provider_id: String,
    config: WebDavConfig,
    base_path: String,
    username: String,
    password: String,
    http: reqwest::Client,
}

impl WebDavBackend {
    pub fn new(
        provider_id: String,
        config: WebDavConfig,
        username: String,
        password: String,
        http: reqwest::Client,
    ) -> Result<Self, AppError> {
        let parsed = Url::parse(&config.base_url)
            .map_err(|e| AppError::Invalid(format!("Invalid WebDAV base URL: {e}")))?;
        let mut base_path = parsed.path().to_string();
        while base_path.ends_with('/') && base_path.len() > 1 {
            base_path.pop();
        }
        if base_path == "/" {
            base_path.clear();
        }
        Ok(Self {
            provider_id,
            config,
            base_path,
            username,
            password,
            http,
        })
    }

    fn normalize_item_path(&self, id: &str) -> Result<String, StorageError> {
        if id == "root" || id == "/" || id.is_empty() {
            return Ok("/".into());
        }
        let mut clean = id.replace('\\', "/");
        if !clean.starts_with('/') {
            clean.insert(0, '/');
        }
        let mut parts = Vec::new();
        for seg in clean.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                return Err(StorageError::Invalid(
                    "Path traversal segments ('..') are not allowed.".into(),
                ));
            }
            parts.push(seg);
        }
        if parts.is_empty() {
            Ok("/".into())
        } else {
            Ok(format!("/{}", parts.join("/")))
        }
    }

    fn full_url(&self, rel_path: &str) -> Result<String, StorageError> {
        let norm = self.normalize_item_path(rel_path)?;
        if norm == "/" {
            return Ok(format!("{}/", self.config.base_url));
        }
        let encoded = norm
            .split('/')
            .filter(|s| !s.is_empty())
            .map(|seg| url::form_urlencoded::byte_serialize(seg.as_bytes()).collect::<String>())
            .collect::<Vec<_>>()
            .join("/");
        Ok(format!("{}/{}", self.config.base_url, encoded))
    }

    fn rel_path_from_href(&self, href: &str) -> Result<String, StorageError> {
        let raw_path = if let Ok(parsed) = Url::parse(href) {
            parsed.path().to_string()
        } else {
            href.to_string()
        };
        let decoded = percent_decode(&raw_path);
        let stripped = if !self.base_path.is_empty() && decoded.starts_with(&self.base_path) {
            &decoded[self.base_path.len()..]
        } else {
            &decoded
        };
        let mut trimmed = stripped.trim_end_matches('/').to_string();
        if trimmed.is_empty() {
            trimmed = "/".into();
        }
        self.normalize_item_path(&trimmed)
    }

    async fn propfind(&self, rel_path: &str, depth: &str) -> Result<Vec<DavResponse>, StorageError> {
        let url = self.full_url(rel_path)?;
        let method = Method::from_bytes(b"PROPFIND")
            .map_err(|e| StorageError::Invalid(e.to_string()))?;
        let resp = self
            .http
            .request(method, &url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Depth", depth)
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(PROPFIND_BODY)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;

        let resp = ensure_webdav_success(resp).await?;
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if bytes.len() > MAX_XML_BYTES {
            return Err(StorageError::Provider(
                "WebDAV response XML exceeded safety size limit.".into(),
            ));
        }
        let xml = String::from_utf8_lossy(&bytes);
        parse_multistatus_xml(&xml)
    }

    fn map_dav_response(&self, resp: DavResponse) -> Result<CloudFile, StorageError> {
        let rel_path = self.rel_path_from_href(&resp.href)?;
        let (parent_id, fallback_name) = if rel_path == "/" {
            (None, "Remote Root".to_string())
        } else {
            let trimmed = rel_path.trim_end_matches('/');
            match trimmed.rsplit_once('/') {
                Some(("", name)) => (Some("/".into()), name.to_string()),
                Some((parent, name)) => (Some(parent.to_string()), name.to_string()),
                None => (Some("/".into()), trimmed.to_string()),
            }
        };
        let name = resp
            .displayname
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_name);
        let mime_type = if resp.is_collection {
            "inode/directory".into()
        } else {
            resp.content_type
                .unwrap_or_else(|| "application/octet-stream".into())
        };
        Ok(CloudFile {
            id: rel_path.clone(),
            provider_id: self.provider_id.clone(),
            name,
            parent_id,
            mime_type,
            size: if resp.is_collection { None } else { resp.content_length },
            modified_at: resp.last_modified,
            created_at: resp.creation_date,
            is_directory: resp.is_collection,
            is_trashed: false,
            can_read: true,
            can_write: true,
            can_rename: rel_path != "/",
            can_delete: rel_path != "/",
            can_move: rel_path != "/",
            can_copy: rel_path != "/",
            is_shared: false,
            checksum: resp.etag.map(|s| s.trim_matches('"').to_string()),
            checksum_algorithm: Some("etag".into()),
            export_formats: vec![],
        })
    }
}

#[async_trait]
impl StorageBackend for WebDavBackend {
    fn provider_type(&self) -> ProviderType {
        ProviderType::Webdav
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            supports_resumable_upload: false,
            supports_range_read: true,
            supports_trash: false,
            supports_restore: false,
            supports_search: false,
            supports_shared_drives: false,
            supports_server_side_copy: true,
            supports_checksums: false,
            supports_pagination: false,
            supports_workspace_export: false,
        }
    }

    async fn get_quota(&self) -> Result<StorageQuota, StorageError> {
        let items = self.propfind("/", "0").await?;
        let first = items.into_iter().next();
        let avail = first.as_ref().and_then(|r| r.quota_available);
        let used = first.as_ref().and_then(|r| r.quota_used);
        let total = match (avail, used) {
            (Some(a), Some(u)) => Some(a.saturating_add(u)),
            _ => None,
        };
        Ok(StorageQuota {
            total_bytes: total,
            used_bytes: used,
            remaining_bytes: avail,
        })
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let target_rel = self.normalize_item_path(directory_id)?;
        let responses = self.propfind(&target_rel, "1").await?;
        let mut items = Vec::new();
        for r in responses {
            let file = self.map_dav_response(r)?;
            if file.id == target_rel {
                continue;
            }
            items.push(file);
        }
        Ok(DirectoryPage {
            total_estimate: Some(items.len() as u64),
            items,
            next_cursor: None,
        })
    }

    async fn list_trash(
        &self,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        Err(StorageError::Unsupported(
            "WebDAV does not provide a standardized trash collection.".into(),
        ))
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        let rel = self.normalize_item_path(item_id)?;
        let mut responses = self.propfind(&rel, "0").await?;
        let first = responses
            .drain(..)
            .next()
            .ok_or_else(|| StorageError::NotFound(rel))?;
        self.map_dav_response(first)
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
        let url = self.full_url(item_id)?;
        let end = offset.saturating_add(length as u64).saturating_sub(1);
        let resp = self
            .http
            .get(&url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Range", format!("bytes={offset}-{end}"))
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;

        let status = resp.status();
        let resp = ensure_webdav_success(resp).await?;
        let body = resp
            .bytes()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        if status == reqwest::StatusCode::OK && (offset > 0 || body.len() > length) {
            let start = (offset as usize).min(body.len());
            let finish = (start + length).min(body.len());
            return Ok(body.slice(start..finish));
        }
        Ok(body)
    }

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError> {
        let parent_rel = self.normalize_item_path(parent_id)?;
        let child_rel = join_rel_path(&parent_rel, name)?;
        let url = self.full_url(&child_rel)?;
        let method =
            Method::from_bytes(b"MKCOL").map_err(|e| StorageError::Invalid(e.to_string()))?;
        let resp = self
            .http
            .request(method, &url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        ensure_webdav_success(resp).await?;
        self.get_metadata(&child_rel).await
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        let parent_rel = self.normalize_item_path(parent_id)?;
        let child_rel = join_rel_path(&parent_rel, name)?;
        let url = self.full_url(&child_rel)?;
        let resp = self
            .http
            .put(&url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Content-Type", mime_type)
            .body(data)
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        ensure_webdav_success(resp).await?;
        self.get_metadata(&child_rel).await
    }

    async fn start_upload_session(
        &self,
        _parent_id: &str,
        _name: &str,
        _mime_type: &str,
        _total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        Err(StorageError::Unsupported(
            "WebDAV RFC 4918 does not standardize multi-request resumable upload sessions.".into(),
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
            "WebDAV does not support resumable upload session chunks.".into(),
        ))
    }

    async fn abort_upload_session(&self, _session: &UploadSession) -> Result<(), StorageError> {
        Ok(())
    }

    async fn upload_stream(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        total_size: Option<u64>,
        stream: BoxChunkStream,
    ) -> Result<CloudFile, StorageError> {
        let parent_rel = self.normalize_item_path(parent_id)?;
        let child_rel = join_rel_path(&parent_rel, name)?;
        let url = self.full_url(&child_rel)?;
        let body = reqwest::Body::wrap_stream(stream);
        let mut req = self
            .http
            .put(&url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Content-Type", mime_type)
            .body(body);
        if let Some(len) = total_size {
            req = req.header("Content-Length", len.to_string());
        }
        let resp = req
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        ensure_webdav_success(resp).await?;
        self.get_metadata(&child_rel).await
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        let src_rel = self.normalize_item_path(item_id)?;
        let parent = match src_rel.rsplit_once('/') {
            Some(("", _)) | None => "/",
            Some((p, _)) => p,
        };
        let dest_rel = join_rel_path(parent, new_name)?;
        self.webdav_move_or_copy(b"MOVE", &src_rel, &dest_rel).await
    }

    async fn delete(&self, item_id: &str, _permanent: bool) -> Result<(), StorageError> {
        let rel = self.normalize_item_path(item_id)?;
        let url = self.full_url(&rel)?;
        let resp = self
            .http
            .delete(&url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        ensure_webdav_success(resp).await?;
        Ok(())
    }

    async fn restore(&self, _item_id: &str) -> Result<CloudFile, StorageError> {
        Err(StorageError::Unsupported(
            "WebDAV does not support restoring deleted items.".into(),
        ))
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        let src_rel = self.normalize_item_path(item_id)?;
        let name = src_rel
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| StorageError::Invalid("Cannot move root directory.".into()))?;
        let dest_parent = self.normalize_item_path(destination_parent_id)?;
        let dest_rel = join_rel_path(&dest_parent, name)?;
        self.webdav_move_or_copy(b"MOVE", &src_rel, &dest_rel).await
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        let src_rel = self.normalize_item_path(item_id)?;
        let fallback = src_rel
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| StorageError::Invalid("Cannot copy root directory.".into()))?;
        let name = new_name.unwrap_or(fallback);
        let dest_parent = self.normalize_item_path(destination_parent_id)?;
        let dest_rel = join_rel_path(&dest_parent, name)?;
        self.webdav_move_or_copy(b"COPY", &src_rel, &dest_rel).await
    }

    async fn search(
        &self,
        _query: &str,
        _scope_folder_id: Option<&str>,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        Err(StorageError::Unsupported(
            "Standard WebDAV does not provide a universal server-side search API.".into(),
        ))
    }

    async fn export_item(
        &self,
        _item_id: &str,
        _target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        Err(StorageError::Unsupported(
            "WebDAV does not support Workspace exports.".into(),
        ))
    }
}

impl WebDavBackend {
    async fn webdav_move_or_copy(
        &self,
        verb: &[u8],
        src_rel: &str,
        dest_rel: &str,
    ) -> Result<CloudFile, StorageError> {
        let src_url = self.full_url(src_rel)?;
        let dest_url = self.full_url(dest_rel)?;
        let method = Method::from_bytes(verb).map_err(|e| StorageError::Invalid(e.to_string()))?;
        let resp = self
            .http
            .request(method, &src_url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Destination", &dest_url)
            .header("Overwrite", "F")
            .send()
            .await
            .map_err(|e| StorageError::Network(e.to_string()))?;
        ensure_webdav_success(resp).await?;
        self.get_metadata(dest_rel).await
    }
}

#[derive(Default, Debug)]
struct DavResponse {
    href: String,
    displayname: Option<String>,
    content_length: Option<u64>,
    last_modified: Option<String>,
    creation_date: Option<String>,
    content_type: Option<String>,
    etag: Option<String>,
    is_collection: bool,
    quota_available: Option<u64>,
    quota_used: Option<u64>,
}

fn local_name(raw: &[u8]) -> &[u8] {
    match raw.iter().rposition(|&b| b == b':') {
        Some(idx) => &raw[idx + 1..],
        None => raw,
    }
}

fn parse_multistatus_xml(xml: &str) -> Result<Vec<DavResponse>, StorageError> {
    if xml.contains("<!DOCTYPE") || xml.contains("<!ENTITY") {
        return Err(StorageError::Provider(
            "Rejected WebDAV XML containing unsafe DOCTYPE/ENTITY declarations.".into(),
        ));
    }
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut responses = Vec::new();
    let mut current: Option<DavResponse> = None;
    let mut current_tag: Option<String> = None;
    let mut in_resourcetype = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = String::from_utf8_lossy(local_name(e.name().as_ref())).to_ascii_lowercase();
                if name == "response" {
                    current = Some(DavResponse::default());
                } else if name == "resourcetype" {
                    in_resourcetype = true;
                } else if name == "collection" && in_resourcetype {
                    if let Some(ref mut cur) = current {
                        cur.is_collection = true;
                    }
                } else if current.is_some() {
                    current_tag = Some(name);
                }
            }
            Ok(Event::Empty(e)) => {
                let name = String::from_utf8_lossy(local_name(e.name().as_ref())).to_ascii_lowercase();
                if name == "collection" && in_resourcetype {
                    if let Some(ref mut cur) = current {
                        cur.is_collection = true;
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if let (Some(cur), Some(tag)) = (current.as_mut(), current_tag.as_deref()) {
                    let text = t
                        .unescape()
                        .map_err(|e| StorageError::Provider(format!("XML unescape error: {e}")))?
                        .into_owned();
                    match tag {
                        "href" => cur.href = text,
                        "displayname" => cur.displayname = Some(text),
                        "getcontentlength" => cur.content_length = text.parse::<u64>().ok(),
                        "getlastmodified" => cur.last_modified = Some(text),
                        "creationdate" => cur.creation_date = Some(text),
                        "getcontenttype" => cur.content_type = Some(text),
                        "getetag" => cur.etag = Some(text),
                        "quota-available-bytes" => cur.quota_available = text.parse::<u64>().ok(),
                        "quota-used-bytes" => cur.quota_used = text.parse::<u64>().ok(),
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                let name = String::from_utf8_lossy(local_name(e.name().as_ref())).to_ascii_lowercase();
                if name == "response" {
                    if let Some(done) = current.take() {
                        if !done.href.is_empty() {
                            responses.push(done);
                        }
                    }
                } else if name == "resourcetype" {
                    in_resourcetype = false;
                }
                current_tag = None;
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(StorageError::Provider(format!(
                    "Malformed WebDAV XML response: {e}"
                )));
            }
            _ => {}
        }
    }
    Ok(responses)
}

fn join_rel_path(parent: &str, name: &str) -> Result<String, StorageError> {
    if name.contains('/') || name.contains('\\') || name == ".." || name == "." || name.is_empty() {
        return Err(StorageError::Invalid("Invalid WebDAV entry name.".into()));
    }
    if parent == "/" {
        Ok(format!("/{name}"))
    } else {
        Ok(format!("{}/{}", parent.trim_end_matches('/'), name))
    }
}

fn percent_decode(input: &str) -> String {
    url::form_urlencoded::parse(format!("p={input}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| input.to_string())
}

async fn ensure_webdav_success(resp: reqwest::Response) -> Result<reqwest::Response, StorageError> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body = resp.text().await.unwrap_or_default();
    Err(match status.as_u16() {
        401 => StorageError::Unauthorized("WebDAV authentication failed.".into()),
        403 => StorageError::Forbidden("WebDAV permission denied.".into()),
        404 => StorageError::NotFound("WebDAV path not found.".into()),
        405 | 409 | 412 => StorageError::Conflict(format!("WebDAV conflict ({status}).")),
        507 => StorageError::QuotaExceeded("WebDAV server storage full.".into()),
        _ => StorageError::Provider(format!("WebDAV HTTP {status}: {body}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn rejects_insecure_remote_http_and_xxe_doctype() {
        assert!(WebDavConfig::validated("http://cloud.example.com/dav".into()).is_err());
        assert!(WebDavConfig::validated("https://cloud.example.com/dav/".into()).is_ok());
        assert!(WebDavConfig::validated("http://127.0.0.1:8080/dav".into()).is_ok());

        let evil_xml = r#"<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><D:multistatus/>"#;
        assert!(parse_multistatus_xml(evil_xml).is_err());
    }

    #[tokio::test]
    async fn executes_full_webdav_lifecycle_against_live_http_server() {
        let state: Arc<Mutex<HashMap<String, (bool, Vec<u8>)>>> = Arc::new(Mutex::new(HashMap::new()));
        state.lock().unwrap().insert("/".into(), (true, vec![]));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv_state = state.clone();

        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let srv_state = srv_state.clone();
                tokio::spawn(async move {
                    let mut raw = Vec::new();
                    let mut buf = [0u8; 4096];
                    let header_end;
                    loop {
                        let n = sock.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = pos + 4;
                            break;
                        }
                    }
                    let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
                    let content_len = head
                        .lines()
                        .find_map(|l| {
                            let lower = l.to_ascii_lowercase();
                            lower.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    while raw.len() < header_end + content_len {
                        let n = sock.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                    }
                    let body = &raw[header_end..(header_end + content_len).min(raw.len())];
                    let first = head.lines().next().unwrap_or("");
                    let mut parts = first.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let req_path = parts.next().unwrap_or("/");
                    let clean_path = if req_path.len() > 1 {
                        req_path.trim_end_matches('/').to_string()
                    } else {
                        "/".to_string()
                    };
                    let depth = head
                        .lines()
                        .find_map(|l| {
                            let lower = l.to_ascii_lowercase();
                            lower.strip_prefix("depth:").map(|v| v.trim().to_string())
                        })
                        .unwrap_or_else(|| "0".into());

                    let (status, out_headers, out_body): (&str, String, Vec<u8>) = match method {
                        "PROPFIND" => {
                            let map = srv_state.lock().unwrap();
                            if !map.contains_key(&clean_path) {
                                ("404 Not Found", "".into(), b"Not Found".to_vec())
                            } else {
                                let mut xml = String::from(r#"<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">"#);
                                for (p, (is_dir, data)) in map.iter() {
                                    let include = p == &clean_path
                                        || (depth == "1"
                                            && p != &clean_path
                                            && ((clean_path == "/" && p.matches('/').count() == 1)
                                                || (clean_path != "/" && p.starts_with(&format!("{clean_path}/")) && !p[clean_path.len() + 1..].contains('/'))));
                                    if include {
                                        let rt = if *is_dir { "<d:collection/>" } else { "" };
                                        xml.push_str(&format!(
                                            "<d:response><d:href>{p}</d:href><d:propstat><d:prop><d:resourcetype>{rt}</d:resourcetype><d:getcontentlength>{}</d:getcontentlength><d:quota-available-bytes>9000</d:quota-available-bytes><d:quota-used-bytes>1000</d:quota-used-bytes></d:prop></d:propstat></d:response>",
                                            data.len()
                                        ));
                                    }
                                }
                                xml.push_str("</d:multistatus>");
                                ("207 Multi-Status", "Content-Type: application/xml\r\n".into(), xml.into_bytes())
                            }
                        }
                        "MKCOL" => {
                            srv_state.lock().unwrap().insert(clean_path, (true, vec![]));
                            ("201 Created", "".into(), vec![])
                        }
                        "PUT" => {
                            srv_state.lock().unwrap().insert(clean_path, (false, body.to_vec()));
                            ("201 Created", "".into(), vec![])
                        }
                        "GET" => {
                            let map = srv_state.lock().unwrap();
                            if let Some((false, data)) = map.get(&clean_path) {
                                ("200 OK", "".into(), data.clone())
                            } else {
                                ("404 Not Found", "".into(), vec![])
                            }
                        }
                        "MOVE" | "COPY" => {
                            let dest_hdr = head
                                .lines()
                                .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("destination")).map(|(_, v)| v.trim().to_string()))
                                .unwrap_or_default();
                            let dest_path = Url::parse(&dest_hdr).map(|u| u.path().trim_end_matches('/').to_string()).unwrap_or_default();
                            let mut map = srv_state.lock().unwrap();
                            if let Some(entry) = map.get(&clean_path).cloned() {
                                map.insert(dest_path, entry);
                                if method == "MOVE" {
                                    map.remove(&clean_path);
                                }
                                ("201 Created", "".into(), vec![])
                            } else {
                                ("404 Not Found", "".into(), vec![])
                            }
                        }
                        "DELETE" => {
                            srv_state.lock().unwrap().remove(&clean_path);
                            ("204 No Content", "".into(), vec![])
                        }
                        _ => ("405 Method Not Allowed", "".into(), vec![]),
                    };

                    let mut resp = format!(
                        "HTTP/1.1 {status}\r\n{out_headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
                        out_body.len()
                    )
                    .into_bytes();
                    resp.extend_from_slice(&out_body);
                    let _ = sock.write_all(&resp).await;
                });
            }
        });

        let cfg = WebDavConfig::validated(format!("http://{addr}")).unwrap();
        let backend = WebDavBackend::new(
            "dav-1".into(),
            cfg,
            "user".into(),
            "pass".into(),
            reqwest::Client::new(),
        )
        .unwrap();

        let quota = backend.get_quota().await.unwrap();
        assert_eq!(quota.total_bytes, Some(10_000));

        let dir = backend.create_directory("root", "Docs").await.unwrap();
        assert!(dir.is_directory);

        let uploaded = backend
            .upload_simple(&dir.id, "hello.txt", "text/plain", Bytes::from_static(b"0123456789"))
            .await
            .unwrap();
        assert_eq!(uploaded.size, Some(10));

        let slice = backend.read_range(&uploaded.id, 3, 4).await.unwrap();
        assert_eq!(slice.as_ref(), b"3456");

        let renamed = backend.rename(&uploaded.id, "renamed.txt").await.unwrap();
        assert_eq!(renamed.name, "renamed.txt");

        let copied = backend.copy_item(&renamed.id, "root", Some("copy.txt")).await.unwrap();
        assert_eq!(copied.name, "copy.txt");

        let root_list = backend.list_dir("root", None, 50).await.unwrap();
        assert_eq!(root_list.items.len(), 2);

        backend.delete(&copied.id, true).await.unwrap();
        assert!(backend.get_metadata(&copied.id).await.is_err());
    }
}
