use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use bytes::Bytes;

use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

#[derive(Clone)]
struct StoredNode {
    meta: CloudFile,
    data: Vec<u8>,
}

struct ActiveUpload {
    parent_id: String,
    name: String,
    mime_type: String,
    buffer: Vec<u8>,
}

pub struct InMemoryMockBackend {
    provider_id: String,
    page_size: usize,
    nodes: Mutex<HashMap<String, StoredNode>>,
    uploads: Mutex<HashMap<String, ActiveUpload>>,
    simulate_timeout: Mutex<bool>,
}

impl InMemoryMockBackend {
    pub fn new(provider_id: &str, page_size: usize) -> Self {
        let mut nodes = HashMap::new();
        let now = chrono::Utc::now().to_rfc3339();
        nodes.insert(
            "root".to_string(),
            StoredNode {
                meta: CloudFile {
                    id: "root".into(),
                    provider_id: provider_id.into(),
                    name: "Remote Root".into(),
                    parent_id: None,
                    mime_type: "inode/directory".into(),
                    size: None,
                    modified_at: Some(now.clone()),
                    created_at: Some(now),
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
                },
                data: vec![],
            },
        );
        Self {
            provider_id: provider_id.into(),
            page_size: page_size.max(1),
            nodes: Mutex::new(nodes),
            uploads: Mutex::new(HashMap::new()),
            simulate_timeout: Mutex::new(false),
        }
    }

    pub fn seed_dir(&self, parent_id: &str, name: &str) -> CloudFile {
        let now = chrono::Utc::now().to_rfc3339();
        let id = format!("dir-{}", uuid::Uuid::new_v4().simple());
        let meta = CloudFile {
            id: id.clone(),
            provider_id: self.provider_id.clone(),
            name: name.into(),
            parent_id: Some(parent_id.into()),
            mime_type: "inode/directory".into(),
            size: None,
            modified_at: Some(now.clone()),
            created_at: Some(now),
            is_directory: true,
            is_trashed: false,
            can_read: true,
            can_write: true,
            can_rename: true,
            can_delete: true,
            can_move: true,
            can_copy: true,
            is_shared: false,
            checksum: None,
            checksum_algorithm: None,
            export_formats: vec![],
        };
        self.nodes
            .lock()
            .unwrap()
            .insert(id, StoredNode { meta: meta.clone(), data: vec![] });
        meta
    }

    pub fn seed_file(&self, parent_id: &str, name: &str, data: Vec<u8>, writable: bool) -> CloudFile {
        let now = chrono::Utc::now().to_rfc3339();
        let id = format!("file-{}", uuid::Uuid::new_v4().simple());
        let meta = CloudFile {
            id: id.clone(),
            provider_id: self.provider_id.clone(),
            name: name.into(),
            parent_id: Some(parent_id.into()),
            mime_type: "text/plain".into(),
            size: Some(data.len() as u64),
            modified_at: Some(now.clone()),
            created_at: Some(now),
            is_directory: false,
            is_trashed: false,
            can_read: true,
            can_write: writable,
            can_rename: writable,
            can_delete: writable,
            can_move: writable,
            can_copy: true,
            is_shared: false,
            checksum: None,
            checksum_algorithm: None,
            export_formats: vec![],
        };
        self.nodes
            .lock()
            .unwrap()
            .insert(id, StoredNode { meta: meta.clone(), data });
        meta
    }

    fn check_timeout(&self) -> Result<(), StorageError> {
        if *self.simulate_timeout.lock().unwrap() {
            return Err(StorageError::Timeout("mock timeout".into()));
        }
        Ok(())
    }
}

#[async_trait]
impl StorageBackend for InMemoryMockBackend {
    fn provider_type(&self) -> ProviderType {
        ProviderType::Webdav
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            supports_resumable_upload: true,
            supports_range_read: true,
            supports_trash: true,
            supports_restore: true,
            supports_search: true,
            supports_shared_drives: false,
            supports_server_side_copy: true,
            supports_checksums: false,
            supports_pagination: true,
            supports_workspace_export: false,
        }
    }

    async fn get_quota(&self) -> Result<StorageQuota, StorageError> {
        self.check_timeout()?;
        let used: u64 = self
            .nodes
            .lock()
            .unwrap()
            .values()
            .filter(|n| !n.meta.is_directory)
            .map(|n| n.data.len() as u64)
            .sum();
        Ok(StorageQuota {
            total_bytes: Some(100_000_000),
            used_bytes: Some(used),
            remaining_bytes: Some(100_000_000u64.saturating_sub(used)),
        })
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        self.check_timeout()?;
        let guard = self.nodes.lock().unwrap();
        let parent = guard
            .get(directory_id)
            .ok_or_else(|| StorageError::NotFound(directory_id.into()))?;
        if !parent.meta.is_directory {
            return Err(StorageError::Invalid("Not a directory".into()));
        }
        let mut children: Vec<CloudFile> = guard
            .values()
            .filter(|n| !n.meta.is_trashed && n.meta.parent_id.as_deref() == Some(directory_id))
            .map(|n| n.meta.clone())
            .collect();
        children.sort_by(|a, b| a.id.cmp(&b.id));
        let offset = cursor.and_then(|c| c.parse::<usize>().ok()).unwrap_or(0);
        let effective_limit = limit.min(self.page_size).max(1);
        let end = (offset + effective_limit).min(children.len());
        let next_cursor = if end < children.len() {
            Some(end.to_string())
        } else {
            None
        };
        Ok(DirectoryPage {
            items: children[offset..end].to_vec(),
            next_cursor,
            total_estimate: Some(children.len() as u64),
        })
    }

    async fn list_trash(
        &self,
        _cursor: Option<&str>,
        _limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        self.check_timeout()?;
        let guard = self.nodes.lock().unwrap();
        let items: Vec<CloudFile> = guard
            .values()
            .filter(|n| n.meta.is_trashed)
            .map(|n| n.meta.clone())
            .collect();
        Ok(DirectoryPage {
            total_estimate: Some(items.len() as u64),
            items,
            next_cursor: None,
        })
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        self.nodes
            .lock()
            .unwrap()
            .get(item_id)
            .map(|n| n.meta.clone())
            .ok_or_else(|| StorageError::NotFound(item_id.into()))
    }

    async fn read_range(
        &self,
        item_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Bytes, StorageError> {
        self.check_timeout()?;
        let guard = self.nodes.lock().unwrap();
        let node = guard
            .get(item_id)
            .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        let start = (offset as usize).min(node.data.len());
        let end = (start + length).min(node.data.len());
        Ok(Bytes::copy_from_slice(&node.data[start..end]))
    }

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        if !self.nodes.lock().unwrap().contains_key(parent_id) {
            return Err(StorageError::NotFound(parent_id.into()));
        }
        Ok(self.seed_dir(parent_id, name))
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        let mut meta = self.seed_file(parent_id, name, data.to_vec(), true);
        meta.mime_type = mime_type.into();
        if let Some(node) = self.nodes.lock().unwrap().get_mut(&meta.id) {
            node.meta.mime_type = mime_type.into();
        }
        Ok(meta)
    }

    async fn start_upload_session(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        _total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        self.check_timeout()?;
        let session_id = uuid::Uuid::new_v4().to_string();
        self.uploads.lock().unwrap().insert(
            session_id.clone(),
            ActiveUpload {
                parent_id: parent_id.into(),
                name: name.into(),
                mime_type: mime_type.into(),
                buffer: Vec::new(),
            },
        );
        Ok(UploadSession {
            session_id: session_id.clone(),
            upload_url: format!("mock://upload/{session_id}"),
            expires_at: None,
            recommended_chunk_size: 1024 * 1024,
        })
    }

    async fn upload_session_chunk(
        &self,
        session: &UploadSession,
        offset: u64,
        total_size: Option<u64>,
        chunk: Bytes,
    ) -> Result<Option<CloudFile>, StorageError> {
        self.check_timeout()?;
        let mut uploads = self.uploads.lock().unwrap();
        let active = uploads
            .get_mut(&session.session_id)
            .ok_or_else(|| StorageError::NotFound(session.session_id.clone()))?;
        if active.buffer.len() as u64 != offset {
            return Err(StorageError::Invalid("Offset mismatch".into()));
        }
        active.buffer.extend_from_slice(&chunk);
        let done = match total_size {
            Some(total) => active.buffer.len() as u64 >= total,
            None => chunk.is_empty(),
        };
        if !done {
            return Ok(None);
        }
        let finished = uploads.remove(&session.session_id).unwrap();
        drop(uploads);
        let mut meta = self.seed_file(&finished.parent_id, &finished.name, finished.buffer, true);
        meta.mime_type = finished.mime_type.clone();
        if let Some(node) = self.nodes.lock().unwrap().get_mut(&meta.id) {
            node.meta.mime_type = finished.mime_type;
        }
        Ok(Some(meta))
    }

    async fn abort_upload_session(&self, session: &UploadSession) -> Result<(), StorageError> {
        self.uploads.lock().unwrap().remove(&session.session_id);
        Ok(())
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        let mut guard = self.nodes.lock().unwrap();
        let node = guard
            .get_mut(item_id)
            .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        node.meta.name = new_name.into();
        Ok(node.meta.clone())
    }

    async fn delete(&self, item_id: &str, permanent: bool) -> Result<(), StorageError> {
        self.check_timeout()?;
        let mut guard = self.nodes.lock().unwrap();
        if permanent {
            guard
                .remove(item_id)
                .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        } else {
            let node = guard
                .get_mut(item_id)
                .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
            node.meta.is_trashed = true;
        }
        Ok(())
    }

    async fn restore(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        let mut guard = self.nodes.lock().unwrap();
        let node = guard
            .get_mut(item_id)
            .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        node.meta.is_trashed = false;
        Ok(node.meta.clone())
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        let mut guard = self.nodes.lock().unwrap();
        if !guard.contains_key(destination_parent_id) {
            return Err(StorageError::NotFound(destination_parent_id.into()));
        }
        let node = guard
            .get_mut(item_id)
            .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        node.meta.parent_id = Some(destination_parent_id.into());
        Ok(node.meta.clone())
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        self.check_timeout()?;
        let src = self
            .nodes
            .lock()
            .unwrap()
            .get(item_id)
            .cloned()
            .ok_or_else(|| StorageError::NotFound(item_id.into()))?;
        let name = new_name.unwrap_or(&src.meta.name);
        if src.meta.is_directory {
            Ok(self.seed_dir(destination_parent_id, name))
        } else {
            Ok(self.seed_file(destination_parent_id, name, src.data, true))
        }
    }

    async fn search(
        &self,
        query: &str,
        _scope_folder_id: Option<&str>,
        _cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        self.check_timeout()?;
        let needle = query.to_lowercase();
        let items: Vec<CloudFile> = self
            .nodes
            .lock()
            .unwrap()
            .values()
            .filter(|n| !n.meta.is_trashed && n.meta.name.to_lowercase().contains(&needle))
            .take(limit)
            .map(|n| n.meta.clone())
            .collect();
        Ok(DirectoryPage {
            total_estimate: Some(items.len() as u64),
            items,
            next_cursor: None,
        })
    }

    async fn export_item(
        &self,
        _item_id: &str,
        _target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        Err(StorageError::Unsupported("Export not supported".into()))
    }
}
