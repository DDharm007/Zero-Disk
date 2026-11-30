use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::database::Database;
use crate::database::repositories::CommitOpRecord;
use crate::errors::AppError;
use crate::filesystem::model::CloudFile;
use crate::filesystem::service::FilesystemService;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitStats {
    pub auto_commit: bool,
    pub virtual_ram_used_bytes: u64,
    pub virtual_ram_limit_bytes: u64,
    pub staged_count: usize,
    pub retrying_count: usize,
    pub failed_count: usize,
    pub committed_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMutationResult {
    pub committed: bool,
    pub item: Option<CloudFile>,
    pub operation: CommitOpRecord,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitBatchReport {
    pub attempted: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub retrying: usize,
    pub results: Vec<CommitOpRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct OpExtra {
    #[serde(default)]
    existing_item_id: Option<String>,
    #[serde(default)]
    new_name: Option<String>,
    #[serde(default)]
    permanent: bool,
    #[serde(default)]
    byte_size: Option<u64>,
}

#[derive(Default)]
struct RamStagingPool {
    buffers: HashMap<String, bytes::Bytes>,
    used_bytes: usize,
}

impl RamStagingPool {
    fn insert(&mut self, id: &str, data: bytes::Bytes, limit_bytes: usize) -> bool {
        if let Some(prev) = self.buffers.remove(id) {
            self.used_bytes = self.used_bytes.saturating_sub(prev.len());
        }
        if self.used_bytes.saturating_add(data.len()) <= limit_bytes {
            self.used_bytes += data.len();
            self.buffers.insert(id.to_string(), data);
            true
        } else {
            false
        }
    }

    fn get(&self, id: &str) -> Option<bytes::Bytes> {
        self.buffers.get(id).cloned()
    }

    fn remove(&mut self, id: &str) {
        if let Some(prev) = self.buffers.remove(id) {
            self.used_bytes = self.used_bytes.saturating_sub(prev.len());
        }
    }
}

pub struct CommitAgent {
    staging_dir: PathBuf,
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
    ram_pool: Mutex<RamStagingPool>,
    app_handle: Mutex<Option<AppHandle>>,
}

impl CommitAgent {
    pub fn new(data_dir: &Path, db: Arc<Database>, fs: Arc<FilesystemService>) -> Result<Arc<Self>, AppError> {
        let staging_dir = data_dir.join("commit_staging");
        std::fs::create_dir_all(&staging_dir)
            .map_err(|e| AppError::Invalid(format!("failed to create commit staging dir: {e}")))?;
        Ok(Arc::new(Self {
            staging_dir,
            db,
            fs,
            ram_pool: Mutex::new(RamStagingPool::default()),
            app_handle: Mutex::new(None),
        }))
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        if let Ok(mut guard) = self.app_handle.lock() {
            *guard = Some(handle);
        }
    }

    fn emit_updated(&self, provider_id: Option<&str>) {
        if let Ok(guard) = self.app_handle.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("commit://updated", provider_id.unwrap_or("all"));
            }
        }
    }

    pub fn start_background_worker(self: &Arc<Self>) {
        let agent = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(5));
            loop {
                ticker.tick().await;
                if let Ok(pending) = agent.db.list_pending_commit_ops(None) {
                    let retryable: Vec<CommitOpRecord> = pending
                        .into_iter()
                        .filter(|op| op.status == "retrying" && op.attempts < op.max_attempts)
                        .collect();
                    for op in retryable {
                        let _ = agent.execute_record(op).await;
                    }
                }
            }
        });
    }

    fn ram_limit_bytes(&self) -> usize {
        self.db
            .get_settings()
            .map(|s| s.ram_buffer_bytes as usize)
            .unwrap_or(64 * 1024 * 1024)
    }

    fn is_auto_commit(&self) -> bool {
        self.db.get_settings().map(|s| s.auto_commit).unwrap_or(true)
    }

    fn max_retries(&self) -> u32 {
        self.db
            .get_settings()
            .map(|s| s.max_retries.max(1))
            .unwrap_or(3)
    }

    pub fn stats(&self, provider_id: Option<&str>) -> Result<CommitStats, AppError> {
        let settings = self.db.get_settings().unwrap_or_default();
        let ops = self.db.list_commit_ops(provider_id, 500)?;
        let ram_used = self
            .ram_pool
            .lock()
            .map(|p| p.used_bytes as u64)
            .unwrap_or(0);
        let mut staged = 0;
        let mut retrying = 0;
        let mut failed = 0;
        let mut committed = 0;
        for op in ops {
            match op.status.as_str() {
                "staged" => staged += 1,
                "retrying" | "committing" => retrying += 1,
                "failed" => failed += 1,
                "committed" => committed += 1,
                _ => {}
            }
        }
        Ok(CommitStats {
            auto_commit: settings.auto_commit,
            virtual_ram_used_bytes: ram_used,
            virtual_ram_limit_bytes: settings.ram_buffer_bytes,
            staged_count: staged,
            retrying_count: retrying,
            failed_count: failed,
            committed_count: committed,
        })
    }

    pub fn list_ops(
        &self,
        provider_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<CommitOpRecord>, AppError> {
        self.db.list_commit_ops(provider_id, limit)
    }

    fn build_op(
        &self,
        provider_id: &str,
        partition_id: Option<&str>,
        op_kind: &str,
        item_name: &str,
        target_id: &str,
        destination_id: Option<&str>,
        mime_type: Option<&str>,
        extra: OpExtra,
    ) -> Result<CommitOpRecord, AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        let extra_json = serde_json::to_string(&extra)
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(CommitOpRecord {
            id: format!("cmt-{}", uuid::Uuid::new_v4().simple()),
            provider_id: provider_id.to_string(),
            partition_id: partition_id.map(str::to_string),
            op_kind: op_kind.to_string(),
            item_name: item_name.to_string(),
            target_id: target_id.to_string(),
            destination_id: destination_id.map(str::to_string),
            mime_type: mime_type.map(str::to_string),
            payload_path: None,
            extra_json: Some(extra_json),
            status: "staged".to_string(),
            attempts: 0,
            max_attempts: self.max_retries(),
            last_error: None,
            remote_item_id: None,
            created_at: now.clone(),
            updated_at: now,
            committed_at: None,
        })
    }

    fn buffer_write_payload(&self, op: &mut CommitOpRecord, data: bytes::Bytes) -> Result<(), AppError> {
        let limit = self.ram_limit_bytes();
        let in_ram = self
            .ram_pool
            .lock()
            .map(|mut pool| pool.insert(&op.id, data.clone(), limit))
            .unwrap_or(false);
        if !in_ram || !self.is_auto_commit() {
            let path = self.staging_dir.join(format!("{}.bin", op.id));
            std::fs::write(&path, &data)
                .map_err(|e| AppError::Invalid(format!("failed to stage file payload: {e}")))?;
            op.payload_path = Some(path.to_string_lossy().into_owned());
        }
        Ok(())
    }

    fn load_write_payload(&self, op: &CommitOpRecord) -> Result<bytes::Bytes, AppError> {
        if let Ok(guard) = self.ram_pool.lock() {
            if let Some(buf) = guard.get(&op.id) {
                return Ok(buf);
            }
        }
        if let Some(ref p) = op.payload_path {
            let raw = std::fs::read(p)
                .map_err(|e| AppError::NotFound(format!("staged file payload missing: {e}")))?;
            return Ok(bytes::Bytes::from(raw));
        }
        Err(AppError::NotFound(
            "Staged write payload is no longer available in memory or staging.".into(),
        ))
    }

    fn cleanup_payload(&self, op: &CommitOpRecord) {
        if let Ok(mut guard) = self.ram_pool.lock() {
            guard.remove(&op.id);
        }
        if let Some(ref p) = op.payload_path {
            let _ = std::fs::remove_file(p);
        }
    }

    pub async fn create_dir(
        &self,
        provider_id: &str,
        parent_id: &str,
        name: &str,
        partition_id: Option<&str>,
    ) -> Result<AgentMutationResult, AppError> {
        let op = self.build_op(
            provider_id,
            partition_id,
            "create_folder",
            name,
            parent_id,
            None,
            Some("application/vnd.zerodisk.folder"),
            OpExtra::default(),
        )?;
        self.run_or_stage(op).await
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
    ) -> Result<AgentMutationResult, AppError> {
        let mut op = self.build_op(
            provider_id,
            partition_id,
            "write_file",
            name,
            parent_id,
            None,
            Some(mime_type),
            OpExtra {
                existing_item_id: existing_item_id.map(str::to_string),
                byte_size: Some(data.len() as u64),
                ..OpExtra::default()
            },
        )?;
        self.buffer_write_payload(&mut op, data)?;
        self.run_or_stage(op).await
    }

    pub async fn rename(
        &self,
        provider_id: &str,
        item_id: &str,
        new_name: &str,
        partition_id: Option<&str>,
    ) -> Result<AgentMutationResult, AppError> {
        let op = self.build_op(
            provider_id,
            partition_id,
            "rename",
            new_name,
            item_id,
            None,
            None,
            OpExtra {
                new_name: Some(new_name.to_string()),
                ..OpExtra::default()
            },
        )?;
        self.run_or_stage(op).await
    }

    pub async fn move_item(
        &self,
        provider_id: &str,
        item_id: &str,
        destination_parent_id: &str,
        partition_id: Option<&str>,
    ) -> Result<AgentMutationResult, AppError> {
        let op = self.build_op(
            provider_id,
            partition_id,
            "move",
            item_id,
            item_id,
            Some(destination_parent_id),
            None,
            OpExtra::default(),
        )?;
        self.run_or_stage(op).await
    }

    pub async fn copy_same_provider(
        &self,
        provider_id: &str,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
        partition_id: Option<&str>,
    ) -> Result<AgentMutationResult, AppError> {
        let op = self.build_op(
            provider_id,
            partition_id,
            "copy",
            new_name.unwrap_or(item_id),
            item_id,
            Some(destination_parent_id),
            None,
            OpExtra {
                new_name: new_name.map(str::to_string),
                ..OpExtra::default()
            },
        )?;
        self.run_or_stage(op).await
    }

    pub async fn delete(
        &self,
        provider_id: &str,
        item_id: &str,
        permanent: bool,
        partition_id: Option<&str>,
    ) -> Result<AgentMutationResult, AppError> {
        let op = self.build_op(
            provider_id,
            partition_id,
            "delete",
            item_id,
            item_id,
            None,
            None,
            OpExtra {
                permanent,
                ..OpExtra::default()
            },
        )?;
        self.run_or_stage(op).await
    }

    async fn run_or_stage(&self, mut op: CommitOpRecord) -> Result<AgentMutationResult, AppError> {
        self.db.insert_commit_op(&op)?;
        if !self.is_auto_commit() {
            self.emit_updated(Some(&op.provider_id));
            return Ok(AgentMutationResult {
                committed: false,
                item: None,
                operation: op,
            });
        }
        let res = self.execute_record_with_item(&mut op).await;
        self.emit_updated(Some(&op.provider_id));
        match res {
            Ok(item) => Ok(AgentMutationResult {
                committed: true,
                item,
                operation: op,
            }),
            Err(err) => {
                // On transient errors during auto-commit, keep queued in retrying state when retryable,
                // while still surfacing the underlying error cleanly if immediate UI expected a result.
                Err(err)
            }
        }
    }

    async fn execute_record(&self, mut op: CommitOpRecord) -> Result<CommitOpRecord, AppError> {
        let _ = self.execute_record_with_item(&mut op).await?;
        self.emit_updated(Some(&op.provider_id));
        Ok(op)
    }

    async fn execute_record_with_item(
        &self,
        op: &mut CommitOpRecord,
    ) -> Result<Option<CloudFile>, AppError> {
        op.status = "committing".into();
        op.attempts += 1;
        op.updated_at = chrono::Utc::now().to_rfc3339();
        let _ = self.db.update_commit_op(op);

        let extra: OpExtra = op
            .extra_json
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok())
            .unwrap_or_default();

        let exec_result: Result<Option<CloudFile>, AppError> = match op.op_kind.as_str() {
            "create_folder" => self
                .fs
                .create_dir(
                    &op.provider_id,
                    &op.target_id,
                    &op.item_name,
                    op.partition_id.as_deref(),
                )
                .await
                .map(Some),
            "write_file" => {
                let bytes = self.load_write_payload(op)?;
                let mime = op.mime_type.as_deref().unwrap_or("application/octet-stream");
                self.fs
                    .write_file_bytes(
                        &op.provider_id,
                        &op.target_id,
                        extra.existing_item_id.as_deref(),
                        &op.item_name,
                        mime,
                        bytes,
                        op.partition_id.as_deref(),
                    )
                    .await
                    .map(Some)
            }
            "rename" => {
                let new_name = extra.new_name.as_deref().unwrap_or(&op.item_name);
                self.fs
                    .rename(
                        &op.provider_id,
                        &op.target_id,
                        new_name,
                        op.partition_id.as_deref(),
                    )
                    .await
                    .map(Some)
            }
            "move" => {
                let dest = op
                    .destination_id
                    .as_deref()
                    .ok_or_else(|| AppError::Invalid("Move op missing destination.".into()))?;
                self.fs
                    .move_item(
                        &op.provider_id,
                        &op.target_id,
                        dest,
                        op.partition_id.as_deref(),
                    )
                    .await
                    .map(Some)
            }
            "copy" => {
                let dest = op
                    .destination_id
                    .as_deref()
                    .ok_or_else(|| AppError::Invalid("Copy op missing destination.".into()))?;
                self.fs
                    .copy_same_provider(
                        &op.provider_id,
                        &op.target_id,
                        dest,
                        extra.new_name.as_deref(),
                        op.partition_id.as_deref(),
                    )
                    .await
                    .map(Some)
            }
            "delete" => self
                .fs
                .delete(
                    &op.provider_id,
                    &op.target_id,
                    extra.permanent,
                    op.partition_id.as_deref(),
                )
                .await
                .map(|_| None),
            other => Err(AppError::Invalid(format!("Unknown commit op '{other}'."))),
        };

        let now = chrono::Utc::now().to_rfc3339();
        match exec_result {
            Ok(item) => {
                op.status = "committed".into();
                op.last_error = None;
                op.remote_item_id = item.as_ref().map(|i| i.id.clone());
                op.updated_at = now.clone();
                op.committed_at = Some(now);
                self.cleanup_payload(op);
                op.payload_path = None;
                self.db.update_commit_op(op)?;
                Ok(item)
            }
            Err(err) => {
                let transient = is_transient_error(&err) && op.attempts < op.max_attempts;
                if transient {
                    op.status = "retrying".into();
                    // Persist payload to disk if it was buffered only in RAM so retries survive restart.
                    if op.op_kind == "write_file" && op.payload_path.is_none() {
                        if let Ok(bytes) = self.load_write_payload(op) {
                            let path = self.staging_dir.join(format!("{}.bin", op.id));
                            if std::fs::write(&path, &bytes).is_ok() {
                                op.payload_path = Some(path.to_string_lossy().into_owned());
                            }
                        }
                    }
                } else {
                    op.status = "failed".into();
                    self.cleanup_payload(op);
                    op.payload_path = None;
                }
                op.last_error = Some(err.to_string());
                op.updated_at = now;
                let _ = self.db.update_commit_op(op);
                Err(err)
            }
        }
    }

    pub async fn commit_pending(
        &self,
        provider_id: Option<&str>,
    ) -> Result<CommitBatchReport, AppError> {
        let mut pending = self.db.list_pending_commit_ops(provider_id)?;
        pending.sort_by(|a, b| {
            op_priority(&a.op_kind)
                .cmp(&op_priority(&b.op_kind))
                .then_with(|| a.created_at.cmp(&b.created_at))
        });

        let attempted = pending.len();
        let mut succeeded = 0;
        let mut failed = 0;
        let mut retrying = 0;
        let mut results = Vec::with_capacity(attempted);

        for mut op in pending {
            match self.execute_record_with_item(&mut op).await {
                Ok(_) => succeeded += 1,
                Err(_) => {
                    if op.status == "retrying" {
                        retrying += 1;
                    } else {
                        failed += 1;
                    }
                }
            }
            results.push(op);
        }
        self.emit_updated(provider_id);

        Ok(CommitBatchReport {
            attempted,
            succeeded,
            failed,
            retrying,
            results,
        })
    }

    pub async fn retry_op(&self, op_id: &str) -> Result<CommitOpRecord, AppError> {
        let mut op = self
            .db
            .get_commit_op(op_id)?
            .ok_or_else(|| AppError::NotFound("Commit operation not found.".into()))?;
        if op.status == "committed" {
            return Ok(op);
        }
        op.attempts = 0;
        let updated = self.execute_record(op).await?;
        Ok(updated)
    }

    pub fn discard_op(&self, op_id: &str) -> Result<(), AppError> {
        if let Some(op) = self.db.delete_commit_op(op_id)? {
            self.cleanup_payload(&op);
            self.emit_updated(Some(&op.provider_id));
        }
        Ok(())
    }

    pub fn clear_committed(&self, provider_id: Option<&str>) -> Result<usize, AppError> {
        let count = self.db.clear_committed_ops(provider_id)?;
        self.emit_updated(provider_id);
        Ok(count)
    }
}

fn op_priority(op_kind: &str) -> u8 {
    match op_kind {
        "create_folder" => 0,
        "write_file" => 1,
        "rename" => 2,
        "move" => 3,
        "copy" => 4,
        "delete" => 5,
        _ => 6,
    }
}

fn is_transient_error(err: &AppError) -> bool {
    matches!(err, AppError::Network(_))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::repositories::{AppSettings, ProviderRecord};
    use crate::filesystem::mock_provider::InMemoryMockBackend;
    use crate::filesystem::traits::StorageBackend;

    async fn setup_agent(
        auto_commit: bool,
    ) -> (Arc<CommitAgent>, Arc<InMemoryMockBackend>, Arc<Database>, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "zerodisk-commits-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let db = Arc::new(Database::open_in_memory().unwrap());
        let now = chrono::Utc::now().to_rfc3339();
        db.upsert_provider(&ProviderRecord {
            id: "prov-1".into(),
            provider_type: "dropbox".into(),
            display_name: "Dropbox".into(),
            account_identifier: "user@example.com".into(),
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: "{}".into(),
            total_bytes: Some(1_000_000),
            used_bytes: Some(0),
            created_at: now.clone(),
            updated_at: now,
        })
        .unwrap();
        let mut settings = AppSettings::default();
        settings.auto_commit = auto_commit;
        db.save_settings(&settings).unwrap();

        let fs = Arc::new(FilesystemService::new(db.clone()));
        let backend = Arc::new(InMemoryMockBackend::new("prov-1", 10));
        fs.register_backend("prov-1".into(), backend.clone()).unwrap();
        let agent = CommitAgent::new(&dir, db.clone(), fs).unwrap();
        (agent, backend, db, dir)
    }

    #[tokio::test]
    async fn auto_commit_pushes_immediately_and_logs_history() {
        let (agent, backend, _db, dir) = setup_agent(true).await;

        let folder = agent.create_dir("prov-1", "root", "Synced", None).await.unwrap();
        assert!(folder.committed);
        let remote_id = folder.item.as_ref().unwrap().id.clone();

        let file = agent
            .write_file_bytes(
                "prov-1",
                &remote_id,
                None,
                "notes.txt",
                "text/plain",
                bytes::Bytes::from_static(b"hello cloud"),
                None,
            )
            .await
            .unwrap();
        assert!(file.committed);

        let listed = backend.list_dir(&remote_id, None, 20).await.unwrap();
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].name, "notes.txt");

        let stats = agent.stats(Some("prov-1")).unwrap();
        assert_eq!(stats.committed_count, 2);
        assert_eq!(stats.staged_count, 0);
        assert_eq!(stats.virtual_ram_used_bytes, 0);

        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn staged_mode_buffers_in_virtual_ram_and_commits_in_dependency_order() {
        let (agent, backend, _db, dir) = setup_agent(false).await;

        let folder_res = agent.create_dir("prov-1", "root", "Drafts", None).await.unwrap();
        assert!(!folder_res.committed);
        assert_eq!(folder_res.operation.status, "staged");

        let file_res = agent
            .write_file_bytes(
                "prov-1",
                "root",
                None,
                "draft.pdf",
                "application/pdf",
                bytes::Bytes::from_static(b"%PDF-1.4 mock"),
                None,
            )
            .await
            .unwrap();
        assert!(!file_res.committed);

        // Before commit, remote cloud still has zero items.
        let before = backend.list_dir("root", None, 20).await.unwrap();
        assert!(before.items.is_empty());
        assert!(agent.stats(Some("prov-1")).unwrap().virtual_ram_used_bytes > 0);

        // Commit batch to cloud.
        let report = agent.commit_pending(Some("prov-1")).await.unwrap();
        assert_eq!(report.attempted, 2);
        assert_eq!(report.succeeded, 2);
        assert_eq!(report.failed, 0);

        let after = backend.list_dir("root", None, 20).await.unwrap();
        assert_eq!(after.items.len(), 2);
        assert_eq!(agent.stats(Some("prov-1")).unwrap().virtual_ram_used_bytes, 0);

        let _ = std::fs::remove_dir_all(dir);
    }
}
