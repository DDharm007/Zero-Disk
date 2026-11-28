use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::database::repositories::PartitionRecord;
use crate::errors::AppError;
use crate::filesystem::service::FilesystemService;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartitionView {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub remote_root_id: String,
    pub remote_root_path: String,
    pub quota_bytes: i64,
    pub used_bytes: i64,
    pub reserved_bytes: i64,
    pub available_bytes: i64,
    pub is_read_only: bool,
    pub created_at: String,
    pub updated_at: String,
}

impl From<PartitionRecord> for PartitionView {
    fn from(r: PartitionRecord) -> Self {
        let available = (r.quota_bytes - r.used_bytes - r.reserved_bytes).max(0);
        Self {
            id: r.id,
            name: r.name,
            provider_id: r.provider_id,
            remote_root_id: r.remote_root_id,
            remote_root_path: r.remote_root_path,
            quota_bytes: r.quota_bytes,
            used_bytes: r.used_bytes,
            reserved_bytes: r.reserved_bytes,
            available_bytes: available,
            is_read_only: r.is_read_only,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePartitionRequest {
    pub name: String,
    pub provider_id: String,
    pub remote_root_id: String,
    pub remote_root_path: String,
    pub quota_bytes: i64,
    pub is_read_only: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePartitionRequest {
    pub id: String,
    pub name: Option<String>,
    pub quota_bytes: Option<i64>,
    pub remote_root_id: Option<String>,
    pub remote_root_path: Option<String>,
    pub is_read_only: Option<bool>,
}

pub struct PartitionManager {
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
}

#[allow(dead_code)]
impl PartitionManager {
    pub fn new(db: Arc<Database>, fs: Arc<FilesystemService>) -> Self {
        Self { db, fs }
    }

    pub fn list_partitions(&self) -> Result<Vec<PartitionView>, AppError> {
        Ok(self
            .db
            .list_partitions()?
            .into_iter()
            .map(PartitionView::from)
            .collect())
    }

    pub async fn create_partition(&self, req: CreatePartitionRequest) -> Result<PartitionView, AppError> {
        let name = validate_partition_name(&req.name)?;
        if req.quota_bytes <= 0 {
            return Err(AppError::Invalid(
                "Partition quota must be greater than zero bytes.".into(),
            ));
        }

        let provider = self
            .db
            .get_provider(&req.provider_id)?
            .ok_or_else(|| AppError::NotFound("Selected cloud provider does not exist.".into()))?;

        let root_meta = self
            .fs
            .get_metadata(&req.provider_id, &req.remote_root_id, None)
            .await?;
        if !root_meta.is_directory {
            return Err(AppError::Invalid(
                "Partition remote root must be a directory.".into(),
            ));
        }

        self.validate_provider_allocation(&req.provider_id, None, req.quota_bytes, provider.total_bytes)
            .await?;

        let used_bytes = self
            .compute_remote_usage(&req.provider_id, &req.remote_root_id)
            .await?;

        let now = chrono::Utc::now().to_rfc3339();
        let record = PartitionRecord {
            id: format!("part-{}", uuid::Uuid::new_v4().simple()),
            name,
            provider_id: req.provider_id,
            remote_root_id: req.remote_root_id,
            remote_root_path: if req.remote_root_path.trim().is_empty() {
                "/".into()
            } else {
                req.remote_root_path.trim().to_string()
            },
            quota_bytes: req.quota_bytes,
            used_bytes,
            reserved_bytes: 0,
            is_read_only: req.is_read_only,
            created_at: now.clone(),
            updated_at: now,
        };
        self.db.create_partition(&record)?;
        Ok(PartitionView::from(record))
    }

    pub async fn update_partition(&self, req: UpdatePartitionRequest) -> Result<PartitionView, AppError> {
        let mut current = self
            .db
            .get_partition(&req.id)?
            .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;

        if let Some(ref new_name) = req.name {
            current.name = validate_partition_name(new_name)?;
        }
        if let Some(ro) = req.is_read_only {
            current.is_read_only = ro;
        }
        if let Some(new_quota) = req.quota_bytes {
            if new_quota <= 0 {
                return Err(AppError::Invalid("Quota must be greater than zero.".into()));
            }
            if new_quota < current.used_bytes + current.reserved_bytes {
                return Err(AppError::Invalid(
                    "New quota cannot be lower than current used plus reserved bytes.".into(),
                ));
            }
            let provider = self
                .db
                .get_provider(&current.provider_id)?
                .ok_or_else(|| AppError::NotFound("Provider not found.".into()))?;
            self.validate_provider_allocation(
                &current.provider_id,
                Some(&current.id),
                new_quota,
                provider.total_bytes,
            )
            .await?;
            current.quota_bytes = new_quota;
        }

        if let Some(ref new_root) = req.remote_root_id {
            if new_root != &current.remote_root_id {
                let has_active_jobs = self.db.list_transfer_jobs()?.into_iter().any(|j| {
                    j.destination_partition_id.as_deref() == Some(&current.id)
                        && matches!(
                            j.status.as_str(),
                            "Queued" | "Preparing" | "Transferring" | "Paused" | "Retrying" | "Verifying"
                        )
                });
                if has_active_jobs {
                    return Err(AppError::Conflict(
                        "Cannot change partition root while transfers are active for this partition."
                            .into(),
                    ));
                }
                let root_meta = self
                    .fs
                    .get_metadata(&current.provider_id, new_root, None)
                    .await?;
                if !root_meta.is_directory {
                    return Err(AppError::Invalid(
                        "Partition remote root must be a directory.".into(),
                    ));
                }
                current.remote_root_id = new_root.clone();
                current.used_bytes = self
                    .compute_remote_usage(&current.provider_id, &current.remote_root_id)
                    .await?;
            }
        }
        if let Some(ref path) = req.remote_root_path {
            if !path.trim().is_empty() {
                current.remote_root_path = path.trim().to_string();
            }
        }

        current.updated_at = chrono::Utc::now().to_rfc3339();
        self.db.update_partition(&current)?;
        Ok(PartitionView::from(current))
    }

    pub fn delete_partition_metadata(&self, partition_id: &str) -> Result<(), AppError> {
        let has_active = self.db.list_transfer_jobs()?.into_iter().any(|j| {
            j.destination_partition_id.as_deref() == Some(partition_id)
                && matches!(
                    j.status.as_str(),
                    "Queued" | "Preparing" | "Transferring" | "Paused" | "Retrying" | "Verifying"
                )
        });
        if has_active {
            return Err(AppError::Conflict(
                "Cancel or wait for active transfers before deleting this partition.".into(),
            ));
        }
        // Only removes local SQLite partition metadata; never deletes remote cloud contents.
        self.db.delete_partition(partition_id)
    }

    pub async fn refresh_usage(&self, partition_id: &str) -> Result<PartitionView, AppError> {
        let mut partition = self
            .db
            .get_partition(partition_id)?
            .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;
        let used = self
            .compute_remote_usage(&partition.provider_id, &partition.remote_root_id)
            .await?;
        partition.used_bytes = used;
        partition.updated_at = chrono::Utc::now().to_rfc3339();
        self.db.update_partition(&partition)?;
        Ok(PartitionView::from(partition))
    }

    pub fn reserve_quota(&self, partition_id: &str, bytes: i64) -> Result<PartitionRecord, AppError> {
        self.db.reserve_partition_quota(partition_id, bytes)
    }

    pub fn release_and_commit_quota(
        &self,
        partition_id: &str,
        reserved_bytes: i64,
        committed_bytes: i64,
    ) -> Result<(), AppError> {
        self.db
            .release_partition_quota(partition_id, reserved_bytes, committed_bytes)
    }

    async fn validate_provider_allocation(
        &self,
        provider_id: &str,
        excluding_partition_id: Option<&str>,
        requested_quota: i64,
        cached_total: Option<i64>,
    ) -> Result<(), AppError> {
        let live_total = match self.fs.get_quota(provider_id).await {
            Ok(q) => q.total_bytes.map(|v| v as i64).or(cached_total),
            Err(_) => cached_total,
        };
        let Some(provider_capacity) = live_total else {
            return Ok(());
        };
        let existing_sum: i64 = self
            .db
            .list_partitions()?
            .into_iter()
            .filter(|p| p.provider_id == provider_id && Some(p.id.as_str()) != excluding_partition_id)
            .map(|p| p.quota_bytes)
            .sum();
        if existing_sum.saturating_add(requested_quota) > provider_capacity {
            return Err(AppError::QuotaExceeded(format!(
                "Combined partition quotas ({} bytes) exceed connected provider capacity ({} bytes).",
                existing_sum.saturating_add(requested_quota),
                provider_capacity
            )));
        }
        Ok(())
    }

    async fn compute_remote_usage(&self, provider_id: &str, root_id: &str) -> Result<i64, AppError> {
        let mut queue = VecDeque::from([root_id.to_string()]);
        let mut visited = HashSet::new();
        let mut total_bytes: u64 = 0;
        let mut dir_count = 0usize;

        while let Some(dir_id) = queue.pop_front() {
            if !visited.insert(dir_id.clone()) || dir_count >= 500 {
                continue;
            }
            dir_count += 1;
            let mut cursor: Option<String> = None;
            loop {
                let page = self
                    .fs
                    .list_dir_with_refresh(provider_id, &dir_id, None, cursor.as_deref(), 200, None, None, true)
                    .await?;
                for item in page.items {
                    if item.is_directory {
                        queue.push_back(item.id);
                    } else if let Some(sz) = item.size {
                        total_bytes = total_bytes.saturating_add(sz);
                    }
                }
                match page.next_cursor {
                    Some(next) => cursor = Some(next),
                    None => break,
                }
            }
        }
        Ok(total_bytes.min(i64::MAX as u64) as i64)
    }
}

fn validate_partition_name(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count == 0 || count > 64 {
        return Err(AppError::Invalid(
            "Partition name must be between 1 and 64 characters.".into(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::Invalid(
            "Partition name cannot contain control characters.".into(),
        ));
    }
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::repositories::ProviderRecord;
    use crate::filesystem::mock_provider::InMemoryMockBackend;

    async fn setup_partition_mgr() -> (PartitionManager, Arc<InMemoryMockBackend>, Arc<Database>) {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let now = chrono::Utc::now().to_rfc3339();
        db.upsert_provider(&ProviderRecord {
            id: "mock-p".into(),
            provider_type: "webdav".into(),
            display_name: "Mock Cloud".into(),
            account_identifier: "u@example.com".into(),
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: "{}".into(),
            total_bytes: Some(100_000_000),
            used_bytes: Some(0),
            created_at: now.clone(),
            updated_at: now,
        })
        .unwrap();

        let fs = Arc::new(FilesystemService::new(db.clone()));
        let backend = Arc::new(InMemoryMockBackend::new("mock-p", 50));
        fs.register_backend("mock-p".into(), backend.clone()).unwrap();
        (PartitionManager::new(db.clone(), fs), backend, db)
    }

    #[tokio::test]
    async fn creates_tracks_quota_refreshes_usage_and_deletes_without_deleting_remote_files() {
        let (mgr, backend, _db) = setup_partition_mgr().await;
        let folder = backend.seed_dir("root", "Work");
        let file = backend.seed_file(&folder.id, "spec.pdf", vec![1u8; 4096], true);

        let created = mgr
            .create_partition(CreatePartitionRequest {
                name: "Work".into(),
                provider_id: "mock-p".into(),
                remote_root_id: folder.id.clone(),
                remote_root_path: "/Work".into(),
                quota_bytes: 10_000,
                is_read_only: false,
            })
            .await
            .unwrap();
        assert_eq!(created.used_bytes, 4096);
        assert_eq!(created.available_bytes, 5904);

        // Concurrent allocation exceeding provider total_bytes (100 MB) must fail.
        let overflow = mgr
            .create_partition(CreatePartitionRequest {
                name: "TooBig".into(),
                provider_id: "mock-p".into(),
                remote_root_id: "root".into(),
                remote_root_path: "/".into(),
                quota_bytes: 100_000_000,
                is_read_only: false,
            })
            .await
            .expect_err("must reject exceeding provider capacity");
        assert!(matches!(overflow, AppError::QuotaExceeded(_)));

        // Reserve & rollback
        let reserved = mgr.reserve_quota(&created.id, 3000).unwrap();
        assert_eq!(reserved.reserved_bytes, 3000);
        assert!(matches!(
            mgr.reserve_quota(&created.id, 3000),
            Err(AppError::QuotaExceeded(_))
        ));
        mgr.release_and_commit_quota(&created.id, 3000, 0).unwrap();

        // Add remote file outside partition service and refresh usage
        backend.seed_file(&folder.id, "extra.bin", vec![2u8; 1024], true);
        let refreshed = mgr.refresh_usage(&created.id).await.unwrap();
        assert_eq!(refreshed.used_bytes, 5120);

        // Delete partition metadata must NOT remove remote files
        mgr.delete_partition_metadata(&created.id).unwrap();
        assert!(mgr.list_partitions().unwrap().is_empty());
        use crate::filesystem::traits::StorageBackend;
        assert!(backend.get_metadata(&file.id).await.is_ok());
    }
}
