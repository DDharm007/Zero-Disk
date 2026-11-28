use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;

use crate::database::Database;
use crate::database::repositories::TransferJobRecord;
use crate::errors::AppError;
use crate::filesystem::service::FilesystemService;
use crate::partitions::PartitionManager;
use crate::transfers::buffer::RamBudget;
use crate::transfers::engine::{
    NoopEventSink, TransferConfig, TransferControl, TransferEventSink, run_cross_provider_transfer,
    run_local_download, run_local_upload,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgressEvent {
    pub job: TransferJobRecord,
    pub speed_bytes_per_sec: u64,
}

pub struct TauriEventSink {
    app: AppHandle,
}

impl TransferEventSink for TauriEventSink {
    fn on_progress(&self, job: &TransferJobRecord, speed_bps: u64) {
        let _ = self.app.emit(
            "transfer://progress",
            TransferProgressEvent {
                job: job.clone(),
                speed_bytes_per_sec: speed_bps,
            },
        );
    }

    fn on_state(&self, job: &TransferJobRecord) {
        let _ = self.app.emit("transfer://state", job.clone());
    }
}

pub struct TransferManager {
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
    partitions: Arc<PartitionManager>,
    budget: Arc<RamBudget>,
    concurrency: Arc<Semaphore>,
    sink: Arc<dyn TransferEventSink>,
    controls: Arc<Mutex<HashMap<String, Arc<TransferControl>>>>,
}

#[allow(dead_code)]
impl TransferManager {
    pub fn new(
        db: Arc<Database>,
        fs: Arc<FilesystemService>,
        partitions: Arc<PartitionManager>,
        app: Option<AppHandle>,
    ) -> Self {
        let settings = db.get_settings().unwrap_or_default();
        let budget = Arc::new(RamBudget::new(settings.ram_buffer_bytes as usize));
        let concurrency = Arc::new(Semaphore::new(settings.concurrent_transfers.max(1) as usize));
        let sink: Arc<dyn TransferEventSink> = match app {
            Some(handle) => Arc::new(TauriEventSink { app: handle }),
            None => Arc::new(NoopEventSink),
        };
        Self {
            db,
            fs,
            partitions,
            budget,
            concurrency,
            sink,
            controls: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[cfg(test)]
    pub fn with_ram_budget(
        db: Arc<Database>,
        fs: Arc<FilesystemService>,
        partitions: Arc<PartitionManager>,
        ram_budget_bytes: usize,
    ) -> Self {
        Self {
            db,
            fs,
            partitions,
            budget: Arc::new(RamBudget::new(ram_budget_bytes)),
            concurrency: Arc::new(Semaphore::new(2)),
            sink: Arc::new(NoopEventSink),
            controls: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn list_jobs(&self) -> Result<Vec<TransferJobRecord>, AppError> {
        self.db.list_transfer_jobs()
    }

    pub fn clear_completed(&self) -> Result<usize, AppError> {
        self.db.clear_completed_transfers()
    }

    pub fn active_count(&self) -> usize {
        self.controls.lock().map(|c| c.len()).unwrap_or(0)
    }

    pub fn cancel_all_active(&self) {
        if let Ok(guard) = self.controls.lock() {
            for ctrl in guard.values() {
                ctrl.cancel.cancel();
            }
        }
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<(), AppError> {
        if let Some(ctrl) = self.controls.lock().map_err(|_| AppError::Lock)?.get(job_id).cloned() {
            ctrl.cancel.cancel();
            return Ok(());
        }
        if let Some(mut job) = self.db.get_transfer_job(job_id)? {
            if matches!(job.status.as_str(), "Queued" | "Paused") {
                job.status = "Cancelled".into();
                job.updated_at = chrono::Utc::now().to_rfc3339();
                self.db.upsert_transfer_job(&job)?;
                self.sink.on_state(&job);
            }
        }
        Ok(())
    }

    pub fn pause_job(&self, job_id: &str) -> Result<(), AppError> {
        let mut job = self
            .db
            .get_transfer_job(job_id)?
            .ok_or_else(|| AppError::NotFound("Transfer job not found.".into()))?;
        if let Some(dst_id) = &job.destination_provider_id {
            let caps = self.fs.get_capabilities(dst_id)?;
            if !caps.supports_resumable_upload {
                return Err(AppError::Unsupported(
                    "Destination provider does not support pausing/resuming uploads.".into(),
                ));
            }
        }
        let ctrl = self
            .controls
            .lock()
            .map_err(|_| AppError::Lock)?
            .get(job_id)
            .cloned()
            .ok_or_else(|| AppError::Invalid("Transfer is not currently active.".into()))?;
        ctrl.paused.store(true, Ordering::SeqCst);
        job.status = "Paused".into();
        job.updated_at = chrono::Utc::now().to_rfc3339();
        self.db.upsert_transfer_job(&job)?;
        self.sink.on_state(&job);
        Ok(())
    }

    pub fn resume_job(&self, job_id: &str) -> Result<(), AppError> {
        let mut job = self
            .db
            .get_transfer_job(job_id)?
            .ok_or_else(|| AppError::NotFound("Transfer job not found.".into()))?;
        let ctrl = self
            .controls
            .lock()
            .map_err(|_| AppError::Lock)?
            .get(job_id)
            .cloned()
            .ok_or_else(|| AppError::Invalid("Transfer session cannot be resumed.".into()))?;
        ctrl.paused.store(false, Ordering::SeqCst);
        ctrl.resume_notify.notify_waiters();
        job.status = "Transferring".into();
        job.updated_at = chrono::Utc::now().to_rfc3339();
        self.db.upsert_transfer_job(&job)?;
        self.sink.on_state(&job);
        Ok(())
    }

    pub async fn enqueue_cross_provider(
        &self,
        source_provider_id: String,
        source_item_id: String,
        source_name: String,
        source_partition_id: Option<String>,
        destination_provider_id: String,
        destination_folder_id: String,
        destination_partition_id: Option<String>,
        is_move: bool,
    ) -> Result<TransferJobRecord, AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        let job = TransferJobRecord {
            id: format!("tx-{}", uuid::Uuid::new_v4().simple()),
            job_kind: if is_move {
                "cross_provider_move".into()
            } else {
                "cross_provider_copy".into()
            },
            source_provider_id: Some(source_provider_id),
            source_item_id,
            source_name,
            destination_provider_id: Some(destination_provider_id),
            destination_folder_id,
            destination_partition_id,
            total_bytes: None,
            transferred_bytes: 0,
            status: "Queued".into(),
            error_details: None,
            source_checksum: None,
            destination_checksum: None,
            verification_note: None,
            resume_session_uri: None,
            created_at: now.clone(),
            updated_at: now,
            completed_at: None,
        };
        self.db.upsert_transfer_job(&job)?;
        self.sink.on_state(&job);

        let ctrl = Arc::new(TransferControl::new());
        self.controls
            .lock()
            .map_err(|_| AppError::Lock)?
            .insert(job.id.clone(), ctrl.clone());

        let db = self.db.clone();
        let fs = self.fs.clone();
        let partitions = self.partitions.clone();
        let budget = self.budget.clone();
        let sink = self.sink.clone();
        let concurrency = self.concurrency.clone();
        let controls = self.controls.clone();
        let job_clone = job.clone();

        tokio::spawn(async move {
            let _permit = concurrency.acquire().await;
            let settings = db.get_settings().unwrap_or_default();
            let res = run_cross_provider_transfer(
                db.clone(),
                fs,
                partitions,
                budget,
                sink.clone(),
                ctrl,
                job_clone.clone(),
                is_move,
                source_partition_id,
                TransferConfig {
                    chunk_size_bytes: settings.chunk_size_bytes as usize,
                    max_retries: settings.max_retries,
                },
            )
            .await;
            if let Err(err) = res {
                if let Ok(Some(mut current)) = db.get_transfer_job(&job_clone.id) {
                    if !matches!(current.status.as_str(), "Completed" | "Failed" | "Cancelled") {
                        current.status = if matches!(err, AppError::Cancelled) {
                            "Cancelled".into()
                        } else {
                            "Failed".into()
                        };
                        current.error_details = Some(err.to_string());
                        current.updated_at = chrono::Utc::now().to_rfc3339();
                        let _ = db.upsert_transfer_job(&current);
                        sink.on_state(&current);
                    }
                }
            }
            if let Ok(mut map) = controls.lock() {
                map.remove(&job_clone.id);
            }
        });

        Ok(job)
    }

    pub async fn enqueue_upload_path(
        &self,
        local_path: PathBuf,
        destination_provider_id: String,
        destination_folder_id: String,
        destination_partition_id: Option<String>,
    ) -> Result<TransferJobRecord, AppError> {
        let name = local_path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| AppError::Invalid("Selected file has an invalid filename.".into()))?
            .to_string();
        let now = chrono::Utc::now().to_rfc3339();
        let job = TransferJobRecord {
            id: format!("tx-{}", uuid::Uuid::new_v4().simple()),
            job_kind: "upload".into(),
            source_provider_id: None,
            source_item_id: local_path.display().to_string(),
            source_name: name,
            destination_provider_id: Some(destination_provider_id),
            destination_folder_id,
            destination_partition_id,
            total_bytes: None,
            transferred_bytes: 0,
            status: "Queued".into(),
            error_details: None,
            source_checksum: None,
            destination_checksum: None,
            verification_note: None,
            resume_session_uri: None,
            created_at: now.clone(),
            updated_at: now,
            completed_at: None,
        };
        self.db.upsert_transfer_job(&job)?;
        self.sink.on_state(&job);

        let ctrl = Arc::new(TransferControl::new());
        self.controls
            .lock()
            .map_err(|_| AppError::Lock)?
            .insert(job.id.clone(), ctrl.clone());

        let db = self.db.clone();
        let fs = self.fs.clone();
        let partitions = self.partitions.clone();
        let budget = self.budget.clone();
        let sink = self.sink.clone();
        let concurrency = self.concurrency.clone();
        let controls = self.controls.clone();
        let job_clone = job.clone();

        tokio::spawn(async move {
            let _permit = concurrency.acquire().await;
            let settings = db.get_settings().unwrap_or_default();
            let res = run_local_upload(
                db.clone(),
                fs,
                partitions,
                budget,
                sink.clone(),
                ctrl,
                job_clone.clone(),
                local_path,
                TransferConfig {
                    chunk_size_bytes: settings.chunk_size_bytes as usize,
                    max_retries: settings.max_retries,
                },
            )
            .await;
            if let Err(err) = res {
                if let Ok(Some(mut current)) = db.get_transfer_job(&job_clone.id) {
                    if !matches!(current.status.as_str(), "Completed" | "Failed" | "Cancelled") {
                        current.status = if matches!(err, AppError::Cancelled) {
                            "Cancelled".into()
                        } else {
                            "Failed".into()
                        };
                        current.error_details = Some(err.to_string());
                        current.updated_at = chrono::Utc::now().to_rfc3339();
                        let _ = db.upsert_transfer_job(&current);
                        sink.on_state(&current);
                    }
                }
            }
            if let Ok(mut map) = controls.lock() {
                map.remove(&job_clone.id);
            }
        });

        Ok(job)
    }

    pub async fn enqueue_download_path(
        &self,
        source_provider_id: String,
        source_item_id: String,
        source_name: String,
        save_path: PathBuf,
    ) -> Result<TransferJobRecord, AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        let job = TransferJobRecord {
            id: format!("tx-{}", uuid::Uuid::new_v4().simple()),
            job_kind: "download".into(),
            source_provider_id: Some(source_provider_id),
            source_item_id,
            source_name,
            destination_provider_id: None,
            destination_folder_id: save_path.display().to_string(),
            destination_partition_id: None,
            total_bytes: None,
            transferred_bytes: 0,
            status: "Queued".into(),
            error_details: None,
            source_checksum: None,
            destination_checksum: None,
            verification_note: None,
            resume_session_uri: None,
            created_at: now.clone(),
            updated_at: now,
            completed_at: None,
        };
        self.db.upsert_transfer_job(&job)?;
        self.sink.on_state(&job);

        let ctrl = Arc::new(TransferControl::new());
        self.controls
            .lock()
            .map_err(|_| AppError::Lock)?
            .insert(job.id.clone(), ctrl.clone());

        let db = self.db.clone();
        let fs = self.fs.clone();
        let budget = self.budget.clone();
        let sink = self.sink.clone();
        let concurrency = self.concurrency.clone();
        let controls = self.controls.clone();
        let job_clone = job.clone();

        tokio::spawn(async move {
            let _permit = concurrency.acquire().await;
            let settings = db.get_settings().unwrap_or_default();
            let res = run_local_download(
                db.clone(),
                fs,
                budget,
                sink.clone(),
                ctrl,
                job_clone.clone(),
                save_path,
                TransferConfig {
                    chunk_size_bytes: settings.chunk_size_bytes as usize,
                    max_retries: settings.max_retries,
                },
            )
            .await;
            if let Err(err) = res {
                if let Ok(Some(mut current)) = db.get_transfer_job(&job_clone.id) {
                    if !matches!(current.status.as_str(), "Completed" | "Failed" | "Cancelled") {
                        current.status = if matches!(err, AppError::Cancelled) {
                            "Cancelled".into()
                        } else {
                            "Failed".into()
                        };
                        current.error_details = Some(err.to_string());
                        current.updated_at = chrono::Utc::now().to_rfc3339();
                        let _ = db.upsert_transfer_job(&current);
                        sink.on_state(&current);
                    }
                }
            }
            if let Ok(mut map) = controls.lock() {
                map.remove(&job_clone.id);
            }
        });

        Ok(job)
    }

    pub async fn retry_job(&self, job_id: &str) -> Result<TransferJobRecord, AppError> {
        let job = self
            .db
            .get_transfer_job(job_id)?
            .ok_or_else(|| AppError::NotFound("Transfer job not found.".into()))?;
        match job.job_kind.as_str() {
            "cross_provider_copy" | "cross_provider_move" => {
                let src_prov = job
                    .source_provider_id
                    .ok_or_else(|| AppError::Invalid("Missing source provider.".into()))?;
                let dst_prov = job
                    .destination_provider_id
                    .ok_or_else(|| AppError::Invalid("Missing destination provider.".into()))?;
                self.enqueue_cross_provider(
                    src_prov,
                    job.source_item_id,
                    job.source_name,
                    None,
                    dst_prov,
                    job.destination_folder_id,
                    job.destination_partition_id,
                    job.job_kind == "cross_provider_move",
                )
                .await
            }
            "upload" => {
                let dst_prov = job
                    .destination_provider_id
                    .ok_or_else(|| AppError::Invalid("Missing destination provider.".into()))?;
                self.enqueue_upload_path(
                    PathBuf::from(job.source_item_id),
                    dst_prov,
                    job.destination_folder_id,
                    job.destination_partition_id,
                )
                .await
            }
            "download" => {
                let src_prov = job
                    .source_provider_id
                    .ok_or_else(|| AppError::Invalid("Missing source provider.".into()))?;
                self.enqueue_download_path(
                    src_prov,
                    job.source_item_id,
                    job.source_name,
                    PathBuf::from(job.destination_folder_id),
                )
                .await
            }
            _ => Err(AppError::Invalid("Unknown transfer job kind.".into())),
        }
    }

    #[allow(dead_code)]
    pub fn peak_ram_bytes(&self) -> usize {
        self.budget.peak_in_flight_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::repositories::ProviderRecord;
    use crate::filesystem::mock_provider::InMemoryMockBackend;
    use crate::filesystem::traits::StorageBackend;
    use sha2::{Digest, Sha256};

    #[tokio::test]
    async fn streams_20mb_cross_provider_within_4mb_ram_cap_and_verifies_integrity() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let now = chrono::Utc::now().to_rfc3339();
        for id in ["src-p", "dst-p"] {
            db.upsert_provider(&ProviderRecord {
                id: id.into(),
                provider_type: "webdav".into(),
                display_name: id.into(),
                account_identifier: format!("{id}@example.com"),
                connection_status: "connected".into(),
                root_identifier: "root".into(),
                config_json: "{}".into(),
                total_bytes: Some(500_000_000),
                used_bytes: Some(0),
                created_at: now.clone(),
                updated_at: now.clone(),
            })
            .unwrap();
        }
        let fs = Arc::new(FilesystemService::new(db.clone()));
        let src_backend = Arc::new(InMemoryMockBackend::new("src-p", 50));
        let dst_backend = Arc::new(InMemoryMockBackend::new("dst-p", 50));
        fs.register_backend("src-p".into(), src_backend.clone()).unwrap();
        fs.register_backend("dst-p".into(), dst_backend.clone()).unwrap();

        let payload: Vec<u8> = (0..(20 * 1024 * 1024)).map(|i| (i % 251) as u8).collect();
        let expected_sha = hex::encode(Sha256::digest(&payload));
        let src_file = src_backend.seed_file("root", "large-20mb.bin", payload, true);

        let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
        let mgr = TransferManager::with_ram_budget(db.clone(), fs.clone(), partitions, 4 * 1024 * 1024);

        let queued = mgr
            .enqueue_cross_provider(
                "src-p".into(),
                src_file.id.clone(),
                src_file.name.clone(),
                None,
                "dst-p".into(),
                "root".into(),
                None,
                true, // cross-provider move!
            )
            .await
            .unwrap();

        let final_job = loop {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            let j = db.get_transfer_job(&queued.id).unwrap().unwrap();
            if matches!(j.status.as_str(), "Completed" | "Failed" | "Cancelled") {
                break j;
            }
        };

        assert_eq!(final_job.status, "Completed", "err: {:?}", final_job.error_details);
        assert_eq!(final_job.source_checksum.as_deref(), Some(expected_sha.as_str()));
        assert!(mgr.peak_ram_bytes() <= 4 * 1024 * 1024);

        // Source was moved to trash only AFTER verified completion
        let src_after = src_backend.get_metadata(&src_file.id).await.unwrap();
        assert!(src_after.is_trashed);

        // Destination bytes match SHA-256
        let dst_list = dst_backend.list_dir("root", None, 10).await.unwrap();
        assert_eq!(dst_list.items.len(), 1);
        let dst_bytes = dst_backend
            .read_range(&dst_list.items[0].id, 0, 20 * 1024 * 1024)
            .await
            .unwrap();
        assert_eq!(hex::encode(Sha256::digest(&dst_bytes)), expected_sha);
    }

    #[tokio::test]
    async fn failure_or_quota_exceeded_preserves_source_and_releases_reservation() {
        use crate::partitions::CreatePartitionRequest;

        let db = Arc::new(Database::open_in_memory().unwrap());
        let now = chrono::Utc::now().to_rfc3339();
        for id in ["src-q", "dst-q"] {
            db.upsert_provider(&ProviderRecord {
                id: id.into(),
                provider_type: "webdav".into(),
                display_name: id.into(),
                account_identifier: format!("{id}@example.com"),
                connection_status: "connected".into(),
                root_identifier: "root".into(),
                config_json: "{}".into(),
                total_bytes: Some(500_000_000),
                used_bytes: Some(0),
                created_at: now.clone(),
                updated_at: now.clone(),
            })
            .unwrap();
        }
        let fs = Arc::new(FilesystemService::new(db.clone()));
        let src_backend = Arc::new(InMemoryMockBackend::new("src-q", 50));
        let dst_backend = Arc::new(InMemoryMockBackend::new("dst-q", 50));
        fs.register_backend("src-q".into(), src_backend.clone()).unwrap();
        fs.register_backend("dst-q".into(), dst_backend.clone()).unwrap();

        let src_file = src_backend.seed_file("root", "too-big.bin", vec![7u8; 4096], true);
        let partitions = Arc::new(PartitionManager::new(db.clone(), fs.clone()));
        let small_part = partitions
            .create_partition(CreatePartitionRequest {
                name: "Small".into(),
                provider_id: "dst-q".into(),
                remote_root_id: "root".into(),
                remote_root_path: "/".into(),
                quota_bytes: 1024,
                is_read_only: false,
            })
            .await
            .unwrap();

        let mgr = TransferManager::with_ram_budget(db.clone(), fs.clone(), partitions, 1024 * 1024);
        let queued = mgr
            .enqueue_cross_provider(
                "src-q".into(),
                src_file.id.clone(),
                src_file.name.clone(),
                None,
                "dst-q".into(),
                "root".into(),
                Some(small_part.id.clone()),
                true,
            )
            .await
            .unwrap();

        let final_job = loop {
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
            let j = db.get_transfer_job(&queued.id).unwrap().unwrap();
            if matches!(j.status.as_str(), "Completed" | "Failed" | "Cancelled") {
                break j;
            }
        };
        assert_eq!(final_job.status, "Failed");
        assert!(!src_backend.get_metadata(&src_file.id).await.unwrap().is_trashed);
        assert_eq!(db.get_partition(&small_part.id).unwrap().unwrap().reserved_bytes, 0);
    }
}
