use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use async_trait::async_trait;
use bytes::Bytes;
use serde::{Deserialize, Serialize};

use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveEntry {
    id: String,
    parent_id: String,
    name: String,
    mime_type: String,
    size: u64,
    is_directory: bool,
    is_trashed: bool,
    created_at: String,
    updated_at: String,
    blob_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DriveIndex {
    entries: Vec<DriveEntry>,
}

#[derive(Debug, Clone)]
struct PendingSession {
    parent_id: String,
    name: String,
    mime_type: String,
    temp_path: PathBuf,
}

pub struct PortalDriveBackend {
    provider_id: String,
    portal_type: String,
    root_dir: PathBuf,
    index: Mutex<DriveIndex>,
    sessions: Mutex<HashMap<String, PendingSession>>,
}

impl PortalDriveBackend {
    pub fn new(
        provider_id: impl Into<String>,
        portal_type: impl AsRef<str>,
        data_dir: &Path,
    ) -> Result<Self, StorageError> {
        let provider_id = provider_id.into();
        let root_dir = data_dir.join("cloud_drives").join(&provider_id);
        let blobs_dir = root_dir.join("blobs");
        fs::create_dir_all(&blobs_dir)
            .map_err(|e| StorageError::Provider(format!("create drive directory: {e}")))?;

        let index_path = root_dir.join("index.json");
        let index: DriveIndex = if index_path.is_file() {
            let raw = fs::read_to_string(&index_path)
                .map_err(|e| StorageError::Provider(format!("read drive index: {e}")))?;
            serde_json::from_str(&raw).unwrap_or_default()
        } else {
            DriveIndex::default()
        };

        Ok(Self {
            provider_id,
            portal_type: portal_type.as_ref().to_string(),
            root_dir,
            index: Mutex::new(index),
            sessions: Mutex::new(HashMap::new()),
        })
    }

    fn normalize_dir_id<'a>(&self, id: &'a str) -> &'a str {
        match id {
            "" | "root" | "dropbox" | "google_drive" | "onedrive" | "terabox" => "root",
            other => other,
        }
    }

    fn blobs_dir(&self) -> PathBuf {
        self.root_dir.join("blobs")
    }

    fn save_index(&self, index: &DriveIndex) -> Result<(), StorageError> {
        let final_path = self.root_dir.join("index.json");
        let tmp_path = self.root_dir.join("index.json.tmp");
        let payload = serde_json::to_vec_pretty(index)
            .map_err(|e| StorageError::Provider(format!("serialize drive index: {e}")))?;
        fs::write(&tmp_path, payload)
            .map_err(|e| StorageError::Provider(format!("write temp drive index: {e}")))?;
        if final_path.exists() {
            let _ = fs::remove_file(&final_path);
        }
        fs::rename(&tmp_path, &final_path)
            .map_err(|e| StorageError::Provider(format!("commit drive index: {e}")))?;
        Ok(())
    }

    fn default_total_bytes(&self) -> u64 {
        match self.portal_type.as_str() {
            "portal_dropbox" => 2 * 1024 * 1024 * 1024,
            "portal_onedrive" => 5 * 1024 * 1024 * 1024,
            "portal_google_drive" => 15 * 1024 * 1024 * 1024,
            "portal_terabox" => 1024 * 1024 * 1024 * 1024,
            _ => 10 * 1024 * 1024 * 1024,
        }
    }

    pub fn quota_snapshot(&self) -> StorageQuota {
        let total = self.default_total_bytes();
        let used: u64 = {
            let idx = self.index.lock().expect("portal drive index lock");
            idx.entries
                .iter()
                .filter(|e| !e.is_trashed && !e.is_directory)
                .map(|e| e.size)
                .sum()
        };
        StorageQuota {
            total_bytes: Some(total),
            used_bytes: Some(used),
            remaining_bytes: Some(total.saturating_sub(used)),
        }
    }

    fn entry_to_cloud_file(&self, e: &DriveEntry) -> CloudFile {
        CloudFile {
            id: e.id.clone(),
            provider_id: self.provider_id.clone(),
            name: e.name.clone(),
            parent_id: Some(e.parent_id.clone()),
            mime_type: e.mime_type.clone(),
            size: if e.is_directory { None } else { Some(e.size) },
            modified_at: Some(e.updated_at.clone()),
            created_at: Some(e.created_at.clone()),
            is_directory: e.is_directory,
            is_trashed: e.is_trashed,
            can_read: true,
            can_write: true,
            can_rename: true,
            can_delete: true,
            can_move: true,
            can_copy: true,
            is_shared: false,
            checksum: None,
            checksum_algorithm: None,
            export_formats: Vec::new(),
        }
    }

    fn ensure_active_directory(idx: &DriveIndex, dir_id: &str) -> Result<(), StorageError> {
        if dir_id == "root" {
            return Ok(());
        }
        match idx.entries.iter().find(|e| e.id == dir_id && !e.is_trashed) {
            Some(entry) if entry.is_directory => Ok(()),
            Some(_) => Err(StorageError::Invalid(
                "Target parent is not a directory.".into(),
            )),
            None => Err(StorageError::NotFound(format!(
                "Directory '{dir_id}' does not exist."
            ))),
        }
    }

    fn is_descendant(idx: &DriveIndex, candidate_id: &str, ancestor_id: &str) -> bool {
        let mut cursor = candidate_id;
        for _ in 0..128 {
            if cursor == ancestor_id {
                return true;
            }
            if cursor == "root" {
                return false;
            }
            match idx.entries.iter().find(|e| e.id == cursor) {
                Some(entry) => cursor = &entry.parent_id,
                None => return false,
            }
        }
        false
    }

    fn collect_subtree_ids(idx: &DriveIndex, root_id: &str) -> Vec<String> {
        let mut ids = vec![root_id.to_string()];
        let mut cursor = 0;
        while cursor < ids.len() {
            let current = ids[cursor].clone();
            cursor += 1;
            for entry in &idx.entries {
                if entry.parent_id == current && !ids.contains(&entry.id) {
                    ids.push(entry.id.clone());
                }
            }
        }
        ids
    }

    fn copy_entry_recursive(
        &self,
        idx: &mut DriveIndex,
        source_id: &str,
        dest_parent_id: &str,
        override_name: Option<&str>,
    ) -> Result<DriveEntry, StorageError> {
        let src = idx
            .entries
            .iter()
            .find(|e| e.id == source_id && !e.is_trashed)
            .cloned()
            .ok_or_else(|| StorageError::NotFound(format!("Source '{source_id}' not found.")))?;
        let new_name = override_name.unwrap_or(&src.name).to_string();
        if idx.entries.iter().any(|e| {
            !e.is_trashed
                && e.parent_id == dest_parent_id
                && e.name.eq_ignore_ascii_case(&new_name)
        }) {
            return Err(StorageError::Conflict(format!(
                "An item named '{new_name}' already exists."
            )));
        }

        let now = chrono::Utc::now().to_rfc3339();
        let new_id = format!("item-{}", uuid::Uuid::new_v4().simple());
        let new_blob = if let Some(ref src_blob) = src.blob_name {
            let blob_id = format!("blob-{}", uuid::Uuid::new_v4().simple());
            let src_path = self.blobs_dir().join(src_blob);
            let dst_path = self.blobs_dir().join(&blob_id);
            if src_path.is_file() {
                fs::copy(&src_path, &dst_path)
                    .map_err(|e| StorageError::Provider(format!("copy file blob: {e}")))?;
            }
            Some(blob_id)
        } else {
            None
        };

        let copied = DriveEntry {
            id: new_id.clone(),
            parent_id: dest_parent_id.to_string(),
            name: new_name,
            mime_type: src.mime_type.clone(),
            size: src.size,
            is_directory: src.is_directory,
            is_trashed: false,
            created_at: now.clone(),
            updated_at: now,
            blob_name: new_blob,
        };
        idx.entries.push(copied.clone());

        if src.is_directory {
            let children: Vec<String> = idx
                .entries
                .iter()
                .filter(|e| !e.is_trashed && e.parent_id == src.id)
                .map(|e| e.id.clone())
                .collect();
            for child_id in children {
                self.copy_entry_recursive(idx, &child_id, &new_id, None)?;
            }
        }
        Ok(copied)
    }

    fn paginate(
        &self,
        mut items: Vec<CloudFile>,
        cursor: Option<&str>,
        limit: usize,
    ) -> DirectoryPage {
        items.sort_by(|a, b| {
            b.is_directory
                .cmp(&a.is_directory)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        let total = items.len() as u64;
        let offset = cursor.and_then(|c| c.parse::<usize>().ok()).unwrap_or(0);
        let page_size = limit.clamp(1, 500);
        let slice = if offset >= items.len() {
            Vec::new()
        } else {
            items[offset..(offset + page_size).min(items.len())].to_vec()
        };
        let next_cursor = if offset + slice.len() < items.len() {
            Some((offset + slice.len()).to_string())
        } else {
            None
        };
        DirectoryPage {
            items: slice,
            next_cursor,
            total_estimate: Some(total),
        }
    }
}

#[async_trait]
impl StorageBackend for PortalDriveBackend {
    fn provider_type(&self) -> ProviderType {
        match self.portal_type.as_str() {
            "portal_google_drive" => ProviderType::GoogleDrive,
            "portal_onedrive" => ProviderType::OneDrive,
            "portal_dropbox" => ProviderType::Dropbox,
            _ => ProviderType::Webdav,
        }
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
        Ok(self.quota_snapshot())
    }

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let dir_id = self.normalize_dir_id(directory_id);
        let idx = self.index.lock().expect("portal drive index lock");
        Self::ensure_active_directory(&idx, dir_id)?;
        let items: Vec<CloudFile> = idx
            .entries
            .iter()
            .filter(|e| !e.is_trashed && e.parent_id == dir_id)
            .map(|e| self.entry_to_cloud_file(e))
            .collect();
        Ok(self.paginate(items, cursor, limit))
    }

    async fn list_trash(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let idx = self.index.lock().expect("portal drive index lock");
        let items: Vec<CloudFile> = idx
            .entries
            .iter()
            .filter(|e| e.is_trashed)
            .map(|e| self.entry_to_cloud_file(e))
            .collect();
        Ok(self.paginate(items, cursor, limit))
    }

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        let norm = self.normalize_dir_id(item_id);
        if norm == "root" {
            return Ok(CloudFile {
                id: "root".into(),
                provider_id: self.provider_id.clone(),
                name: "Root".into(),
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
                export_formats: Vec::new(),
            });
        }

        let idx = self.index.lock().expect("portal drive index lock");
        let entry = idx
            .entries
            .iter()
            .find(|e| e.id == item_id)
            .ok_or_else(|| StorageError::NotFound(format!("Item '{item_id}' not found.")))?;
        Ok(self.entry_to_cloud_file(entry))
    }

    async fn read_range(
        &self,
        item_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Bytes, StorageError> {
        let (blob_name, size) = {
            let idx = self.index.lock().expect("portal drive index lock");
            let entry = idx
                .entries
                .iter()
                .find(|e| e.id == item_id && !e.is_trashed)
                .ok_or_else(|| StorageError::NotFound(format!("File '{item_id}' not found.")))?;
            if entry.is_directory {
                return Err(StorageError::Invalid("Cannot read bytes from a folder.".into()));
            }
            let blob = entry
                .blob_name
                .clone()
                .ok_or_else(|| StorageError::NotFound("Missing file blob.".into()))?;
            (blob, entry.size)
        };

        if offset >= size || length == 0 {
            return Ok(Bytes::new());
        }

        let mut file = File::open(self.blobs_dir().join(blob_name))
            .map_err(|e| StorageError::Provider(format!("open file blob: {e}")))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| StorageError::Provider(format!("seek file blob: {e}")))?;
        let to_read = (size - offset).min(length as u64) as usize;
        let mut buf = vec![0u8; to_read];
        file.read_exact(&mut buf)
            .map_err(|e| StorageError::Provider(format!("read file blob: {e}")))?;
        Ok(Bytes::from(buf))
    }

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError> {
        let parent = self.normalize_dir_id(parent_id).to_string();
        let mut idx = self.index.lock().expect("portal drive index lock");
        Self::ensure_active_directory(&idx, &parent)?;
        if idx.entries.iter().any(|e| {
            !e.is_trashed && e.parent_id == parent && e.name.eq_ignore_ascii_case(name)
        }) {
            return Err(StorageError::Conflict(format!(
                "An item named '{name}' already exists."
            )));
        }

        let now = chrono::Utc::now().to_rfc3339();
        let entry = DriveEntry {
            id: format!("dir-{}", uuid::Uuid::new_v4().simple()),
            parent_id: parent,
            name: name.to_string(),
            mime_type: "inode/directory".into(),
            size: 0,
            is_directory: true,
            is_trashed: false,
            created_at: now.clone(),
            updated_at: now,
            blob_name: None,
        };
        let out = self.entry_to_cloud_file(&entry);
        idx.entries.push(entry);
        self.save_index(&idx)?;
        Ok(out)
    }

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError> {
        let parent = self.normalize_dir_id(parent_id).to_string();
        let mut idx = self.index.lock().expect("portal drive index lock");
        Self::ensure_active_directory(&idx, &parent)?;
        let now = chrono::Utc::now().to_rfc3339();

        if let Some(pos) = idx
            .entries
            .iter()
            .position(|e| !e.is_trashed && e.parent_id == parent && e.name == name)
        {
            if idx.entries[pos].is_directory {
                return Err(StorageError::Conflict(format!(
                    "Cannot overwrite folder '{name}' with a file."
                )));
            }
            let blob_id = idx.entries[pos]
                .blob_name
                .clone()
                .unwrap_or_else(|| format!("blob-{}", uuid::Uuid::new_v4().simple()));
            fs::write(self.blobs_dir().join(&blob_id), &data)
                .map_err(|e| StorageError::Provider(format!("write file blob: {e}")))?;
            idx.entries[pos].blob_name = Some(blob_id);
            idx.entries[pos].mime_type = mime_type.to_string();
            idx.entries[pos].size = data.len() as u64;
            idx.entries[pos].updated_at = now;
            let out = self.entry_to_cloud_file(&idx.entries[pos]);
            self.save_index(&idx)?;
            return Ok(out);
        }

        let blob_id = format!("blob-{}", uuid::Uuid::new_v4().simple());
        fs::write(self.blobs_dir().join(&blob_id), &data)
            .map_err(|e| StorageError::Provider(format!("write file blob: {e}")))?;

        let entry = DriveEntry {
            id: format!("file-{}", uuid::Uuid::new_v4().simple()),
            parent_id: parent,
            name: name.to_string(),
            mime_type: mime_type.to_string(),
            size: data.len() as u64,
            is_directory: false,
            is_trashed: false,
            created_at: now.clone(),
            updated_at: now,
            blob_name: Some(blob_id),
        };
        let out = self.entry_to_cloud_file(&entry);
        idx.entries.push(entry);
        self.save_index(&idx)?;
        Ok(out)
    }

    async fn start_upload_session(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        _total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError> {
        let parent = self.normalize_dir_id(parent_id).to_string();
        {
            let idx = self.index.lock().expect("portal drive index lock");
            Self::ensure_active_directory(&idx, &parent)?;
        }

        let session_id = format!("sess-{}", uuid::Uuid::new_v4().simple());
        let temp_path = self.blobs_dir().join(format!(".tmp-{session_id}"));
        File::create(&temp_path)
            .map_err(|e| StorageError::Provider(format!("create upload temp file: {e}")))?;

        self.sessions
            .lock()
            .expect("portal drive sessions lock")
            .insert(
                session_id.clone(),
                PendingSession {
                    parent_id: parent,
                    name: name.to_string(),
                    mime_type: mime_type.to_string(),
                    temp_path,
                },
            );

        Ok(UploadSession {
            session_id: session_id.clone(),
            upload_url: format!("portal://{session_id}"),
            expires_at: None,
            recommended_chunk_size: 4 * 1024 * 1024,
        })
    }

    async fn upload_session_chunk(
        &self,
        session: &UploadSession,
        offset: u64,
        total_size: Option<u64>,
        chunk: Bytes,
    ) -> Result<Option<CloudFile>, StorageError> {
        let pending = {
            let guard = self.sessions.lock().expect("portal drive sessions lock");
            guard
                .get(&session.session_id)
                .cloned()
                .ok_or_else(|| StorageError::NotFound("Upload session expired.".into()))?
        };

        let mut file = fs::OpenOptions::new()
            .write(true)
            .open(&pending.temp_path)
            .map_err(|e| StorageError::Provider(format!("open upload temp file: {e}")))?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| StorageError::Provider(format!("seek upload temp file: {e}")))?;
        file.write_all(&chunk)
            .map_err(|e| StorageError::Provider(format!("write upload chunk: {e}")))?;
        drop(file);

        let finished = match total_size {
            Some(total) => offset + (chunk.len() as u64) >= total,
            None => true,
        };
        if !finished {
            return Ok(None);
        }

        self.sessions
            .lock()
            .expect("portal drive sessions lock")
            .remove(&session.session_id);
        let bytes = fs::read(&pending.temp_path)
            .map_err(|e| StorageError::Provider(format!("read completed upload: {e}")))?;
        let _ = fs::remove_file(&pending.temp_path);

        let created = self
            .upload_simple(
                &pending.parent_id,
                &pending.name,
                &pending.mime_type,
                Bytes::from(bytes),
            )
            .await?;
        Ok(Some(created))
    }

    async fn abort_upload_session(&self, session: &UploadSession) -> Result<(), StorageError> {
        if let Some(pending) = self
            .sessions
            .lock()
            .expect("portal drive sessions lock")
            .remove(&session.session_id)
        {
            let _ = fs::remove_file(pending.temp_path);
        }
        Ok(())
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError> {
        let mut idx = self.index.lock().expect("portal drive index lock");
        let parent_id = idx
            .entries
            .iter()
            .find(|e| e.id == item_id && !e.is_trashed)
            .map(|e| e.parent_id.clone())
            .ok_or_else(|| StorageError::NotFound(format!("Item '{item_id}' not found.")))?;
        if idx.entries.iter().any(|e| {
            !e.is_trashed
                && e.id != item_id
                && e.parent_id == parent_id
                && e.name.eq_ignore_ascii_case(new_name)
        }) {
            return Err(StorageError::Conflict(format!(
                "An item named '{new_name}' already exists."
            )));
        }

        let pos = idx.entries.iter().position(|e| e.id == item_id).unwrap();
        idx.entries[pos].name = new_name.to_string();
        idx.entries[pos].updated_at = chrono::Utc::now().to_rfc3339();
        let out = self.entry_to_cloud_file(&idx.entries[pos]);
        self.save_index(&idx)?;
        Ok(out)
    }

    async fn delete(&self, item_id: &str, permanent: bool) -> Result<(), StorageError> {
        let mut idx = self.index.lock().expect("portal drive index lock");
        if !idx.entries.iter().any(|e| e.id == item_id) {
            return Err(StorageError::NotFound(format!("Item '{item_id}' not found.")));
        }
        let ids = Self::collect_subtree_ids(&idx, item_id);
        if permanent {
            for entry in &idx.entries {
                if ids.contains(&entry.id) {
                    if let Some(ref blob) = entry.blob_name {
                        let _ = fs::remove_file(self.blobs_dir().join(blob));
                    }
                }
            }
            idx.entries.retain(|e| !ids.contains(&e.id));
        } else {
            let now = chrono::Utc::now().to_rfc3339();
            for entry in &mut idx.entries {
                if ids.contains(&entry.id) {
                    entry.is_trashed = true;
                    entry.updated_at = now.clone();
                }
            }
        }
        self.save_index(&idx)?;
        Ok(())
    }

    async fn restore(&self, item_id: &str) -> Result<CloudFile, StorageError> {
        let mut idx = self.index.lock().expect("portal drive index lock");
        let parent_id = idx
            .entries
            .iter()
            .find(|e| e.id == item_id)
            .map(|e| e.parent_id.clone())
            .ok_or_else(|| StorageError::NotFound(format!("Item '{item_id}' not found.")))?;
        let parent_alive = Self::ensure_active_directory(&idx, &parent_id).is_ok();
        let ids = Self::collect_subtree_ids(&idx, item_id);
        let now = chrono::Utc::now().to_rfc3339();
        for entry in &mut idx.entries {
            if ids.contains(&entry.id) {
                entry.is_trashed = false;
                entry.updated_at = now.clone();
                if entry.id == item_id && !parent_alive {
                    entry.parent_id = "root".into();
                }
            }
        }
        let restored = idx
            .entries
            .iter()
            .find(|e| e.id == item_id)
            .map(|e| self.entry_to_cloud_file(e))
            .unwrap();
        self.save_index(&idx)?;
        Ok(restored)
    }

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError> {
        let dest = self.normalize_dir_id(destination_parent_id).to_string();
        let mut idx = self.index.lock().expect("portal drive index lock");
        Self::ensure_active_directory(&idx, &dest)?;
        let src_name = idx
            .entries
            .iter()
            .find(|e| e.id == item_id && !e.is_trashed)
            .map(|e| e.name.clone())
            .ok_or_else(|| StorageError::NotFound(format!("Item '{item_id}' not found.")))?;

        if Self::is_descendant(&idx, &dest, item_id) {
            return Err(StorageError::Invalid(
                "Cannot move a folder into itself or a subfolder.".into(),
            ));
        }
        if idx.entries.iter().any(|e| {
            !e.is_trashed
                && e.id != item_id
                && e.parent_id == dest
                && e.name.eq_ignore_ascii_case(&src_name)
        }) {
            return Err(StorageError::Conflict(format!(
                "An item named '{src_name}' already exists in destination."
            )));
        }

        let pos = idx.entries.iter().position(|e| e.id == item_id).unwrap();
        idx.entries[pos].parent_id = dest;
        idx.entries[pos].updated_at = chrono::Utc::now().to_rfc3339();
        let out = self.entry_to_cloud_file(&idx.entries[pos]);
        self.save_index(&idx)?;
        Ok(out)
    }

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError> {
        let dest = self.normalize_dir_id(destination_parent_id).to_string();
        let mut idx = self.index.lock().expect("portal drive index lock");
        Self::ensure_active_directory(&idx, &dest)?;
        let copied = self.copy_entry_recursive(&mut idx, item_id, &dest, new_name)?;
        let out = self.entry_to_cloud_file(&copied);
        self.save_index(&idx)?;
        Ok(out)
    }

    async fn search(
        &self,
        query: &str,
        scope_folder_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError> {
        let q = query.trim().to_lowercase();
        let idx = self.index.lock().expect("portal drive index lock");
        let scope_norm = scope_folder_id.map(|s| self.normalize_dir_id(s));
        let items: Vec<CloudFile> = idx
            .entries
            .iter()
            .filter(|e| {
                !e.is_trashed
                    && e.name.to_lowercase().contains(&q)
                    && match scope_norm {
                        Some("root") | None => true,
                        Some(folder) => Self::is_descendant(&idx, &e.id, folder),
                    }
            })
            .map(|e| self.entry_to_cloud_file(e))
            .collect();
        Ok(self.paginate(items, cursor, limit))
    }

    async fn export_item(
        &self,
        _item_id: &str,
        _target_mime_type: &str,
    ) -> Result<Bytes, StorageError> {
        Err(StorageError::Unsupported(
            "Workspace export is not applicable to standard cloud drives.".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn full_portal_drive_lifecycle_and_trash_restore_work() {
        let temp_root = std::env::temp_dir().join(format!(
            "zerodisk-portal-drive-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let backend = PortalDriveBackend::new("prov-portal-dropbox", "portal_dropbox", &temp_root)
            .expect("create backend");

        let folder = backend
            .create_directory("dropbox", "Projects")
            .await
            .expect("create folder");
        assert!(folder.is_directory);

        let uploaded = backend
            .upload_simple(&folder.id, "notes.txt", "text/plain", Bytes::from("hello world"))
            .await
            .expect("upload file");
        assert_eq!(uploaded.size, Some(11));

        let slice = backend.read_range(&uploaded.id, 6, 5).await.expect("read_range");
        assert_eq!(slice.as_ref(), b"world");

        let renamed = backend.rename(&uploaded.id, "readme.txt").await.expect("rename");
        assert_eq!(renamed.name, "readme.txt");

        let copied = backend
            .copy_item(&renamed.id, "root", Some("readme-copy.txt"))
            .await
            .expect("copy");
        assert_eq!(copied.name, "readme-copy.txt");

        let search_hits = backend.search("readme", None, None, 20).await.expect("search");
        assert_eq!(search_hits.items.len(), 2);

        backend.delete(&renamed.id, false).await.expect("soft delete");
        let trash = backend.list_trash(None, 20).await.expect("list_trash");
        assert_eq!(trash.items.len(), 1);

        let restored = backend.restore(&renamed.id).await.expect("restore");
        assert!(!restored.is_trashed);

        let quota = backend.get_quota().await.expect("quota");
        assert_eq!(quota.used_bytes, Some(22));

        let _ = fs::remove_dir_all(&temp_root);
    }
}
