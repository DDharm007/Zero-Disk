use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use base64::Engine;

use crate::cache::MetadataCache;
use crate::database::Database;
use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, PreviewPayload, ProviderCapabilities, SortDirection, SortField,
    StorageQuota,
};
use crate::filesystem::traits::{StorageBackend, StorageError};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(45);
const PREVIEW_MAX_BYTES: usize = 2 * 1024 * 1024;

pub struct FilesystemService {
    db: Arc<Database>,
    backends: RwLock<HashMap<String, Arc<dyn StorageBackend>>>,
    cache: MetadataCache,
}

#[allow(dead_code)]
impl FilesystemService {
    pub fn new(db: Arc<Database>) -> Self {
        Self {
            db,
            backends: RwLock::new(HashMap::new()),
            cache: MetadataCache::new(),
        }
    }

    pub fn clear_cache(&self) {
        self.cache.clear_all();
    }

    fn cache_ttl(&self) -> Duration {
        let secs = self
            .db
            .get_settings()
            .map(|s| s.cache_ttl_seconds)
            .unwrap_or(60);
        Duration::from_secs(secs)
    }

    pub fn register_backend(&self, provider_id: String, backend: Arc<dyn StorageBackend>) -> Result<(), AppError> {
        let mut map = self.backends.write().map_err(|_| AppError::Lock)?;
        map.insert(provider_id, backend);
        Ok(())
    }

    pub fn unregister_backend(&self, provider_id: &str) -> Result<(), AppError> {
        let mut map = self.backends.write().map_err(|_| AppError::Lock)?;
        map.remove(provider_id);
        self.cache.invalidate_provider(provider_id);
        Ok(())
    }

    pub fn get_backend(&self, provider_id: &str) -> Result<Arc<dyn StorageBackend>, AppError> {
        let map = self.backends.read().map_err(|_| AppError::Lock)?;
        map.get(provider_id)
            .cloned()
            .ok_or_else(|| AppError::NotFound(format!("Provider '{provider_id}' is not connected.")))
    }

    pub fn registered_provider_ids(&self) -> Result<Vec<String>, AppError> {
        let map = self.backends.read().map_err(|_| AppError::Lock)?;
        Ok(map.keys().cloned().collect())
    }

    pub fn get_capabilities(&self, provider_id: &str) -> Result<ProviderCapabilities, AppError> {
        Ok(self.get_backend(provider_id)?.capabilities())
    }

    pub async fn get_quota(&self, provider_id: &str) -> Result<StorageQuota, AppError> {
        let backend = self.get_backend(provider_id)?;
        let quota = with_timeout(backend.get_quota()).await?;
        let _ = self.db.update_provider_status_and_quota(
            provider_id,
            "connected",
            quota.total_bytes.map(|v| v as i64),
            quota.used_bytes.map(|v| v as i64),
        );
        Ok(quota)
    }

    pub async fn list_dir(
        &self,
        provider_id: &str,
        directory_id: &str,
        partition_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
        sort_by: Option<SortField>,
        sort_direction: Option<SortDirection>,
    ) -> Result<DirectoryPage, AppError> {
        self.list_dir_with_refresh(
            provider_id,
            directory_id,
            partition_id,
            cursor,
            limit,
            sort_by,
            sort_direction,
            false,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn list_dir_with_refresh(
        &self,
        provider_id: &str,
        directory_id: &str,
        partition_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
        sort_by: Option<SortField>,
        sort_direction: Option<SortDirection>,
        force_refresh: bool,
    ) -> Result<DirectoryPage, AppError> {
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.verify_partition_scope(pid, provider_id, directory_id, &backend)
                .await?;
        }
        let capped_limit = limit.clamp(1, 500);
        let cache_key = MetadataCache::dir_key(provider_id, directory_id, cursor, capped_limit);
        let mut page = if !force_refresh {
            if let Some(hit) = self.cache.get_dir(&cache_key, self.cache_ttl()) {
                hit
            } else {
                let fetched =
                    with_timeout(backend.list_dir(directory_id, cursor, capped_limit)).await?;
                self.cache.put_dir(cache_key, fetched.clone());
                fetched
            }
        } else {
            self.cache.invalidate_provider(provider_id);
            let fetched =
                with_timeout(backend.list_dir(directory_id, cursor, capped_limit)).await?;
            self.cache.put_dir(cache_key, fetched.clone());
            fetched
        };
        if let Some(field) = sort_by {
            sort_items(&mut page.items, field, sort_direction.unwrap_or(SortDirection::Asc));
        }
        Ok(page)
    }

    pub async fn list_trash(
        &self,
        provider_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, AppError> {
        let backend = self.get_backend(provider_id)?;
        if !backend.capabilities().supports_trash {
            return Err(AppError::Unsupported(
                "This provider does not expose a trash view.".into(),
            ));
        }
        with_timeout(backend.list_trash(cursor, limit.clamp(1, 500))).await
    }

    pub async fn get_metadata(
        &self,
        provider_id: &str,
        item_id: &str,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
        }
        with_timeout(backend.get_metadata(item_id)).await
    }

    pub async fn create_dir(
        &self,
        provider_id: &str,
        parent_id: &str,
        name: &str,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        let clean_name = validate_item_name(name)?;
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.ensure_partition_writable(pid)?;
            self.verify_partition_scope(pid, provider_id, parent_id, &backend)
                .await?;
        }
        let parent_meta = with_timeout(backend.get_metadata(parent_id)).await?;
        if !parent_meta.is_directory {
            return Err(AppError::Invalid("Parent item is not a directory.".into()));
        }
        if !parent_meta.can_write {
            return Err(AppError::Forbidden(
                "Destination folder does not allow creating subfolders.".into(),
            ));
        }
        let created = with_timeout(backend.create_directory(parent_id, &clean_name)).await?;
        self.cache.invalidate_provider(provider_id);
        Ok(created)
    }

    pub async fn rename(
        &self,
        provider_id: &str,
        item_id: &str,
        new_name: &str,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        let clean_name = validate_item_name(new_name)?;
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.ensure_partition_writable(pid)?;
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if !meta.can_rename {
            return Err(AppError::Forbidden(
                "This item cannot be renamed on the provider.".into(),
            ));
        }
        let renamed = with_timeout(backend.rename(item_id, &clean_name)).await?;
        self.cache.invalidate_provider(provider_id);
        Ok(renamed)
    }

    pub async fn delete(
        &self,
        provider_id: &str,
        item_id: &str,
        permanent: bool,
        partition_id: Option<&str>,
    ) -> Result<(), AppError> {
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            let partition = self.ensure_partition_writable(pid)?;
            if partition.remote_root_id == item_id {
                return Err(AppError::Forbidden(
                    "Cannot delete the root folder of an active partition.".into(),
                ));
            }
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if !meta.can_delete {
            return Err(AppError::Forbidden(
                "This item cannot be deleted on the provider.".into(),
            ));
        }
        with_timeout(backend.delete(item_id, permanent)).await?;
        self.cache.invalidate_provider(provider_id);
        Ok(())
    }

    pub async fn restore(&self, provider_id: &str, item_id: &str) -> Result<CloudFile, AppError> {
        let backend = self.get_backend(provider_id)?;
        if !backend.capabilities().supports_restore {
            return Err(AppError::Unsupported(
                "This provider does not support restoring items from trash.".into(),
            ));
        }
        let restored = with_timeout(backend.restore(item_id)).await?;
        self.cache.invalidate_provider(provider_id);
        Ok(restored)
    }

    pub async fn move_item(
        &self,
        provider_id: &str,
        item_id: &str,
        destination_parent_id: &str,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        if item_id == destination_parent_id {
            return Err(AppError::Invalid(
                "Cannot move an item into itself.".into(),
            ));
        }
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.ensure_partition_writable(pid)?;
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
            self.verify_partition_scope(pid, provider_id, destination_parent_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if !meta.can_move {
            return Err(AppError::Forbidden(
                "This item cannot be moved on the provider.".into(),
            ));
        }
        let dest_meta = with_timeout(backend.get_metadata(destination_parent_id)).await?;
        if !dest_meta.is_directory || !dest_meta.can_write {
            return Err(AppError::Forbidden(
                "Destination folder is not writable.".into(),
            ));
        }
        let moved = with_timeout(backend.move_item(item_id, destination_parent_id)).await?;
        self.cache.invalidate_provider(provider_id);
        Ok(moved)
    }

    pub async fn copy_same_provider(
        &self,
        provider_id: &str,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        if let Some(name) = new_name {
            validate_item_name(name)?;
        }
        let backend = self.get_backend(provider_id)?;
        if !backend.capabilities().supports_server_side_copy {
            return Err(AppError::Unsupported(
                "Server-side copy is not supported by this provider; use the streaming transfer engine."
                    .into(),
            ));
        }
        if let Some(pid) = partition_id {
            self.ensure_partition_writable(pid)?;
            self.verify_partition_scope(pid, provider_id, destination_parent_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if !meta.can_copy {
            return Err(AppError::Forbidden("This item cannot be copied.".into()));
        }
        if let Some(pid) = partition_id {
            if let Some(size) = meta.size {
                self.db.reserve_partition_quota(pid, size as i64)?;
                let res = with_timeout(backend.copy_item(item_id, destination_parent_id, new_name))
                    .await;
                match res {
                    Ok(copied) => {
                        let _ = self.db.release_partition_quota(pid, size as i64, size as i64);
                        return Ok(copied);
                    }
                    Err(e) => {
                        let _ = self.db.release_partition_quota(pid, size as i64, 0);
                        return Err(e);
                    }
                }
            }
        }
        with_timeout(backend.copy_item(item_id, destination_parent_id, new_name)).await
    }

    pub async fn search(
        &self,
        provider_id: &str,
        query: &str,
        scope_folder_id: Option<&str>,
        partition_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, AppError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Err(AppError::Invalid("Search query cannot be empty.".into()));
        }
        let backend = self.get_backend(provider_id)?;
        if !backend.capabilities().supports_search {
            return Err(AppError::Unsupported(
                "This provider does not support remote search.".into(),
            ));
        }
        let effective_scope = if let Some(pid) = partition_id {
            let partition = self
                .db
                .get_partition(pid)?
                .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;
            if partition.provider_id != provider_id {
                return Err(AppError::Invalid(
                    "Partition does not belong to the requested provider.".into(),
                ));
            }
            if let Some(folder) = scope_folder_id {
                self.verify_partition_scope(pid, provider_id, folder, &backend)
                    .await?;
                Some(folder.to_string())
            } else {
                Some(partition.remote_root_id)
            }
        } else {
            scope_folder_id.map(str::to_string)
        };

        with_timeout(backend.search(trimmed, effective_scope.as_deref(), cursor, limit.clamp(1, 200)))
            .await
    }

    pub async fn read_preview(
        &self,
        provider_id: &str,
        item_id: &str,
        partition_id: Option<&str>,
        max_bytes: Option<usize>,
        export_mime: Option<&str>,
    ) -> Result<PreviewPayload, AppError> {
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if meta.is_directory {
            return Err(AppError::Invalid("Cannot preview a directory.".into()));
        }
        if !meta.can_read {
            return Err(AppError::Forbidden("Item is not readable.".into()));
        }

        if let Some(target_mime) = export_mime {
            if !backend.capabilities().supports_workspace_export {
                return Err(AppError::Unsupported(
                    "Provider does not support document export.".into(),
                ));
            }
            let bytes = with_timeout(backend.export_item(item_id, target_mime)).await?;
            let capped = bytes.len().min(PREVIEW_MAX_BYTES);
            let truncated = bytes.len() > PREVIEW_MAX_BYTES;
            return Ok(PreviewPayload {
                item: meta,
                mime_type: target_mime.to_string(),
                data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes[..capped]),
                total_size: Some(bytes.len() as u64),
                truncated,
                exported_from_workspace: true,
            });
        }

        let limit = max_bytes.unwrap_or(PREVIEW_MAX_BYTES).clamp(1, PREVIEW_MAX_BYTES);
        let bytes = with_timeout(backend.read_range(item_id, 0, limit)).await?;
        let total_size = meta.size;
        let truncated = match total_size {
            Some(total) => (bytes.len() as u64) < total,
            None => bytes.len() >= limit,
        };
        Ok(PreviewPayload {
            mime_type: meta.mime_type.clone(),
            item: meta,
            data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
            total_size,
            truncated,
            exported_from_workspace: false,
        })
    }

    pub async fn read_file_bytes(
        &self,
        provider_id: &str,
        item_id: &str,
        partition_id: Option<&str>,
    ) -> Result<PreviewPayload, AppError> {
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.verify_partition_scope(pid, provider_id, item_id, &backend)
                .await?;
        }
        let meta = with_timeout(backend.get_metadata(item_id)).await?;
        if meta.is_directory {
            return Err(AppError::Invalid("Cannot read file bytes of a folder.".into()));
        }
        if !meta.can_read {
            return Err(AppError::Forbidden("Item is not readable.".into()));
        }
        const MAX_EDITOR_BYTES: usize = 32 * 1024 * 1024;
        const CHUNK: usize = 4 * 1024 * 1024;
        let expected_size = meta.size.map(|s| (s as usize).min(MAX_EDITOR_BYTES));
        let mut all = Vec::new();
        let mut offset: u64 = 0;
        loop {
            let to_read = match expected_size {
                Some(exp) => {
                    let rem = exp.saturating_sub(all.len());
                    if rem == 0 {
                        break;
                    }
                    rem.min(CHUNK)
                }
                None => CHUNK.min(MAX_EDITOR_BYTES.saturating_sub(all.len())),
            };
            if to_read == 0 {
                break;
            }
            let chunk = with_timeout(backend.read_range(item_id, offset, to_read)).await?;
            if chunk.is_empty() {
                break;
            }
            offset += chunk.len() as u64;
            all.extend_from_slice(&chunk);
            if chunk.len() < to_read && expected_size.is_none() {
                break;
            }
        }
        let truncated = meta.size.is_some_and(|s| s > MAX_EDITOR_BYTES as u64);
        Ok(PreviewPayload {
            mime_type: meta.mime_type.clone(),
            total_size: meta.size,
            item: meta,
            data_base64: base64::engine::general_purpose::STANDARD.encode(&all),
            truncated,
            exported_from_workspace: false,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn write_file_bytes(
        &self,
        provider_id: &str,
        parent_id: &str,
        existing_item_id: Option<&str>,
        name: &str,
        mime_type: &str,
        data: bytes::Bytes,
        partition_id: Option<&str>,
    ) -> Result<CloudFile, AppError> {
        let clean_name = validate_item_name(name)?;
        let backend = self.get_backend(provider_id)?;
        if let Some(pid) = partition_id {
            self.ensure_partition_writable(pid)?;
            self.verify_partition_scope(pid, provider_id, parent_id, &backend)
                .await?;
            let byte_delta = data.len() as i64;
            if byte_delta > 0 {
                self.db.reserve_partition_quota(pid, byte_delta)?;
            }
        }

        let uploaded =
            with_timeout(backend.upload_simple(parent_id, &clean_name, mime_type, data.clone()))
                .await;
        match uploaded {
            Ok(saved) => {
                if let Some(pid) = partition_id {
                    let delta = data.len() as i64;
                    if delta > 0 {
                        let _ = self.db.release_partition_quota(pid, delta, delta);
                    }
                }
                if let Some(old_id) = existing_item_id {
                    if old_id != saved.id {
                        let _ = with_timeout(backend.delete(old_id, false)).await;
                    }
                }
                self.cache.invalidate_provider(provider_id);
                Ok(saved)
            }
            Err(err) => {
                if let Some(pid) = partition_id {
                    let delta = data.len() as i64;
                    if delta > 0 {
                        let _ = self.db.release_partition_quota(pid, delta, 0);
                    }
                }
                Err(err)
            }
        }
    }

    pub fn ensure_partition_writable(
        &self,
        partition_id: &str,
    ) -> Result<crate::database::repositories::PartitionRecord, AppError> {
        let partition = self
            .db
            .get_partition(partition_id)?
            .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;
        if partition.is_read_only {
            return Err(AppError::ReadOnly(format!(
                "Partition '{}' is configured as read-only.",
                partition.name
            )));
        }
        Ok(partition)
    }

    pub async fn verify_partition_scope(
        &self,
        partition_id: &str,
        provider_id: &str,
        item_id: &str,
        backend: &Arc<dyn StorageBackend>,
    ) -> Result<(), AppError> {
        let partition = self
            .db
            .get_partition(partition_id)?
            .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;
        if partition.provider_id != provider_id {
            return Err(AppError::Invalid(
                "Partition does not belong to this provider.".into(),
            ));
        }
        if item_id == partition.remote_root_id {
            return Ok(());
        }

        let mut current = item_id.to_string();
        let mut seen = HashSet::new();
        for _ in 0..64 {
            if !seen.insert(current.clone()) {
                break;
            }
            let meta = with_timeout(backend.get_metadata(&current)).await?;
            match meta.parent_id {
                Some(parent) if parent == partition.remote_root_id => return Ok(()),
                Some(parent) => current = parent,
                None => break,
            }
        }
        Err(AppError::Forbidden(format!(
            "Item '{}' is outside partition '{}'.",
            item_id, partition.name
        )))
    }
}

pub fn validate_item_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err(AppError::Invalid("Item name cannot be empty or '.' / '..'.".into()));
    }
    if trimmed.chars().count() > 255 {
        return Err(AppError::Invalid(
            "Item name cannot exceed 255 characters.".into(),
        ));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err(AppError::Invalid(
            "Item name cannot contain slashes or null bytes.".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Invalid(
            "Item name cannot contain control characters.".into(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn sort_items(items: &mut [CloudFile], field: SortField, direction: SortDirection) {
    items.sort_by(|a, b| {
        let dir_ord = b.is_directory.cmp(&a.is_directory);
        if dir_ord != std::cmp::Ordering::Equal {
            return dir_ord;
        }
        let ord = match field {
            SortField::Name => natural_cmp(&a.name, &b.name),
            SortField::Size => a.size.unwrap_or(0).cmp(&b.size.unwrap_or(0)),
            SortField::ModifiedAt => a
                .modified_at
                .as_deref()
                .unwrap_or("")
                .cmp(b.modified_at.as_deref().unwrap_or("")),
            SortField::MimeType => a.mime_type.to_lowercase().cmp(&b.mime_type.to_lowercase()),
        };
        let ord = match direction {
            SortDirection::Asc => ord,
            SortDirection::Desc => ord.reverse(),
        };
        if ord == std::cmp::Ordering::Equal {
            a.id.cmp(&b.id)
        } else {
            ord
        }
    });
}

fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let lower_a = a.to_lowercase();
    let lower_b = b.to_lowercase();
    lower_a.cmp(&lower_b).then_with(|| a.cmp(b))
}

async fn with_timeout<F, T>(fut: F) -> Result<T, AppError>
where
    F: std::future::Future<Output = Result<T, StorageError>>,
{
    match tokio::time::timeout(DEFAULT_TIMEOUT, fut).await {
        Ok(Ok(val)) => Ok(val),
        Ok(Err(err)) => Err(err.into()),
        Err(_) => Err(AppError::Network(
            "Cloud provider request timed out.".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::repositories::{PartitionRecord, ProviderRecord};
    use crate::filesystem::mock_provider::InMemoryMockBackend;

    async fn setup_service() -> (FilesystemService, Arc<InMemoryMockBackend>, Arc<Database>) {
        let db = Arc::new(Database::open_in_memory().expect("open memory db"));
        let now = chrono::Utc::now().to_rfc3339();
        db.upsert_provider(&ProviderRecord {
            id: "mock-1".into(),
            provider_type: "webdav".into(),
            display_name: "Mock Cloud".into(),
            account_identifier: "mock@example.com".into(),
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: "{}".into(),
            total_bytes: Some(10_000_000),
            used_bytes: Some(0),
            created_at: now.clone(),
            updated_at: now,
        })
        .unwrap();

        let service = FilesystemService::new(db.clone());
        let backend = Arc::new(InMemoryMockBackend::new("mock-1", 2));
        service
            .register_backend("mock-1".into(), backend.clone())
            .unwrap();
        (service, backend, db)
    }

    #[tokio::test]
    async fn lists_paginates_creates_renames_moves_and_deletes_via_vfs() {
        let (service, backend, _db) = setup_service().await;
        backend.seed_file("root", "a.txt", b"hello".to_vec(), true);
        backend.seed_file("root", "b.txt", b"world".to_vec(), true);
        backend.seed_file("root", "b.txt", b"duplicate name".to_vec(), true);

        let page1 = service
            .list_dir("mock-1", "root", None, None, 2, Some(SortField::Name), Some(SortDirection::Asc))
            .await
            .unwrap();
        assert_eq!(page1.items.len(), 2);
        assert!(page1.next_cursor.is_some());

        let page2 = service
            .list_dir(
                "mock-1",
                "root",
                None,
                page1.next_cursor.as_deref(),
                2,
                Some(SortField::Name),
                Some(SortDirection::Asc),
            )
            .await
            .unwrap();
        assert_eq!(page2.items.len(), 1);
        assert!(page2.next_cursor.is_none());

        let folder = service
            .create_dir("mock-1", "root", "Projects", None)
            .await
            .unwrap();
        let renamed = service
            .rename("mock-1", &folder.id, "Active Projects", None)
            .await
            .unwrap();
        assert_eq!(renamed.name, "Active Projects");

        let moved = service
            .move_item("mock-1", &page1.items[0].id, &renamed.id, None)
            .await
            .unwrap();
        assert_eq!(moved.parent_id.as_deref(), Some(renamed.id.as_str()));

        service
            .delete("mock-1", &moved.id, false, None)
            .await
            .unwrap();
        let trash = service.list_trash("mock-1", None, 20).await.unwrap();
        assert_eq!(trash.items.len(), 1);
        service.restore("mock-1", &moved.id).await.unwrap();
    }

    #[tokio::test]
    async fn enforces_partition_scope_read_only_and_permission_restrictions() {
        let (service, backend, db) = setup_service().await;
        let inside = backend.seed_dir("root", "Work");
        let outside = backend.seed_file("root", "secret.txt", b"top-secret".to_vec(), true);
        let readonly_file = backend.seed_file(&inside.id, "locked.txt", b"lock".to_vec(), false);

        let now = chrono::Utc::now().to_rfc3339();
        db.create_partition(&PartitionRecord {
            id: "part-work".into(),
            name: "Work".into(),
            provider_id: "mock-1".into(),
            remote_root_id: inside.id.clone(),
            remote_root_path: "/Work".into(),
            quota_bytes: 5_000_000,
            used_bytes: 0,
            reserved_bytes: 0,
            is_read_only: false,
            created_at: now.clone(),
            updated_at: now.clone(),
        })
        .unwrap();

        let err_scope = service
            .get_metadata("mock-1", &outside.id, Some("part-work"))
            .await
            .expect_err("must block access outside partition root");
        assert!(matches!(err_scope, AppError::Forbidden(_)));

        let err_perm = service
            .rename("mock-1", &readonly_file.id, "unlocked.txt", Some("part-work"))
            .await
            .expect_err("must block rename on non-renamable file");
        assert!(matches!(err_perm, AppError::Forbidden(_)));

        let mut ro_part = db.get_partition("part-work").unwrap().unwrap();
        ro_part.is_read_only = true;
        db.update_partition(&ro_part).unwrap();

        let err_ro = service
            .create_dir("mock-1", &inside.id, "Subfolder", Some("part-work"))
            .await
            .expect_err("must block mutation in read-only partition");
        assert!(matches!(err_ro, AppError::ReadOnly(_)));

        let err_missing = service
            .get_metadata("mock-1", "does-not-exist", None)
            .await
            .expect_err("must return NotFound");
        assert!(matches!(err_missing, AppError::NotFound(_)));
    }
}
