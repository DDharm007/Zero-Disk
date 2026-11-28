use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use bytes::Bytes;
use futures_util::stream;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use crate::database::Database;
use crate::database::repositories::TransferJobRecord;
use crate::errors::AppError;
use crate::filesystem::model::CloudFile;
use crate::filesystem::service::FilesystemService;
use crate::filesystem::traits::{BoxChunkStream, StorageBackend, StorageError};
use crate::partitions::PartitionManager;
use crate::transfers::buffer::{RamBudget, create_bounded_channel};

pub trait TransferEventSink: Send + Sync {
    fn on_progress(&self, job: &TransferJobRecord, speed_bps: u64);
    fn on_state(&self, job: &TransferJobRecord);
}

pub struct NoopEventSink;

impl TransferEventSink for NoopEventSink {
    fn on_progress(&self, _job: &TransferJobRecord, _speed_bps: u64) {}
    fn on_state(&self, _job: &TransferJobRecord) {}
}

pub struct TransferControl {
    pub cancel: CancellationToken,
    pub paused: AtomicBool,
    pub resume_notify: tokio::sync::Notify,
}

impl TransferControl {
    pub fn new() -> Self {
        Self {
            cancel: CancellationToken::new(),
            paused: AtomicBool::new(false),
            resume_notify: tokio::sync::Notify::new(),
        }
    }

    pub async fn wait_if_paused(&self) -> Result<(), AppError> {
        while self.paused.load(Ordering::SeqCst) {
            if self.cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            tokio::select! {
                _ = self.cancel.cancelled() => return Err(AppError::Cancelled),
                _ = self.resume_notify.notified() => {}
            }
        }
        if self.cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        Ok(())
    }
}

pub struct TransferConfig {
    pub chunk_size_bytes: usize,
    pub max_retries: u32,
}

pub async fn run_cross_provider_transfer(
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
    partitions: Arc<PartitionManager>,
    budget: Arc<RamBudget>,
    sink: Arc<dyn TransferEventSink>,
    control: Arc<TransferControl>,
    mut job: TransferJobRecord,
    delete_source_after_verify: bool,
    source_partition_id: Option<String>,
    cfg: TransferConfig,
) -> Result<TransferJobRecord, AppError> {
    let src_provider = job
        .source_provider_id
        .clone()
        .ok_or_else(|| AppError::Invalid("Source provider is required.".into()))?;
    let dst_provider = job
        .destination_provider_id
        .clone()
        .ok_or_else(|| AppError::Invalid("Destination provider is required.".into()))?;

    let src_backend = fs.get_backend(&src_provider)?;
    let dst_backend = fs.get_backend(&dst_provider)?;

    if let Some(ref src_pid) = source_partition_id {
        if delete_source_after_verify {
            fs.ensure_partition_writable(src_pid)?;
        }
        fs.verify_partition_scope(src_pid, &src_provider, &job.source_item_id, &src_backend)
            .await?;
    }
    if let Some(ref dst_pid) = job.destination_partition_id {
        fs.ensure_partition_writable(dst_pid)?;
        fs.verify_partition_scope(dst_pid, &dst_provider, &job.destination_folder_id, &dst_backend)
            .await?;
    }

    let src_meta = src_backend
        .get_metadata(&job.source_item_id)
        .await
        .map_err(AppError::from)?;
    if src_meta.is_directory {
        return Err(AppError::Invalid(
            "Directory streaming must enqueue child files individually.".into(),
        ));
    }
    let total_size = src_meta.size.ok_or_else(|| {
        AppError::Unsupported("Cannot stream remote file with unknown size.".into())
    })?;

    let reserved_bytes = if let Some(ref dst_pid) = job.destination_partition_id {
        partitions.reserve_quota(dst_pid, total_size as i64)?;
        total_size as i64
    } else {
        0
    };

    job.total_bytes = Some(total_size as i64);
    job.status = "Preparing".into();
    job.updated_at = chrono::Utc::now().to_rfc3339();
    db.upsert_transfer_job(&job)?;
    sink.on_state(&job);

    let outcome = execute_cloud_to_cloud(
        &db,
        &budget,
        &sink,
        &control,
        &mut job,
        &src_backend,
        &dst_backend,
        &src_meta,
        total_size,
        &cfg,
    )
    .await;

    match outcome {
        Ok((dest_file, source_sha256, note)) => {
            if delete_source_after_verify {
                if let Err(err) = src_backend.delete(&job.source_item_id, false).await {
                    let _ = release_reservation(&partitions, &job.destination_partition_id, reserved_bytes, total_size as i64);
                    job.status = "Failed".into();
                    job.error_details = Some(format!(
                        "Destination verified, but source deletion failed: {err}"
                    ));
                    job.updated_at = chrono::Utc::now().to_rfc3339();
                    let _ = db.upsert_transfer_job(&job);
                    sink.on_state(&job);
                    return Err(err.into());
                }
            }
            release_reservation(
                &partitions,
                &job.destination_partition_id,
                reserved_bytes,
                total_size as i64,
            )?;
            job.status = "Completed".into();
            job.transferred_bytes = total_size as i64;
            job.source_checksum = Some(source_sha256);
            job.destination_checksum = dest_file.checksum;
            job.verification_note = Some(note);
            job.completed_at = Some(chrono::Utc::now().to_rfc3339());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            db.upsert_transfer_job(&job)?;
            sink.on_state(&job);
            Ok(job)
        }
        Err(err) => {
            let _ = release_reservation(&partitions, &job.destination_partition_id, reserved_bytes, 0);
            job.status = if matches!(err, AppError::Cancelled) {
                "Cancelled".into()
            } else {
                "Failed".into()
            };
            job.error_details = Some(err.to_string());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            let _ = db.upsert_transfer_job(&job);
            sink.on_state(&job);
            Err(err)
        }
    }
}

async fn execute_cloud_to_cloud(
    db: &Arc<Database>,
    budget: &Arc<RamBudget>,
    sink: &Arc<dyn TransferEventSink>,
    control: &Arc<TransferControl>,
    job: &mut TransferJobRecord,
    src_backend: &Arc<dyn StorageBackend>,
    dst_backend: &Arc<dyn StorageBackend>,
    src_meta: &CloudFile,
    total_size: u64,
    cfg: &TransferConfig,
) -> Result<(CloudFile, String, String), AppError> {
    let chunk_size = cfg.chunk_size_bytes.max(64 * 1024).min(budget.capacity_bytes());
    let (tx, mut rx) = create_bounded_channel(3);

    job.status = "Transferring".into();
    job.updated_at = chrono::Utc::now().to_rfc3339();
    db.upsert_transfer_job(job)?;
    sink.on_state(job);

    let prod_src = src_backend.clone();
    let prod_id = src_meta.id.clone();
    let prod_budget = budget.clone();
    let prod_ctrl = control.clone();
    let prod_retries = cfg.max_retries;

    let producer = tokio::spawn(async move {
        let mut hasher = Sha256::new();
        let mut offset = 0u64;
        while offset < total_size {
            prod_ctrl.wait_if_paused().await?;
            let to_read = ((total_size - offset) as usize).min(chunk_size);
            let data = retry_storage(prod_retries, &prod_ctrl, || {
                prod_src.read_range(&prod_id, offset, to_read)
            })
            .await?;
            if data.is_empty() {
                return Err(AppError::Network(
                    "Source stream ended prematurely before expected byte count.".into(),
                ));
            }
            hasher.update(&data);
            offset += data.len() as u64;
            let buffered = prod_budget.allocate_chunk(data).await?;
            if tx.send(buffered).await.is_err() {
                return Err(AppError::Cancelled);
            }
        }
        Ok::<String, AppError>(hex::encode(hasher.finalize()))
    });

    let started = std::time::Instant::now();
    let dst_caps = dst_backend.capabilities();
    let dest_file: CloudFile = if dst_caps.supports_resumable_upload && total_size > 0 {
        let session = dst_backend
            .start_upload_session(
                &job.destination_folder_id,
                &job.source_name,
                &src_meta.mime_type,
                Some(total_size),
            )
            .await
            .map_err(AppError::from)?;
        job.resume_session_uri = Some(session.upload_url.clone());
        let _ = db.upsert_transfer_job(job);

        let mut offset = 0u64;
        let mut final_file: Option<CloudFile> = None;
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk) = rx.recv().await {
            if let Err(err) = control.wait_if_paused().await {
                let _ = dst_backend.abort_upload_session(&session).await;
                return Err(err);
            }
            let bytes = chunk.data.clone();
            let len = bytes.len() as u64;
            let upload_res = retry_storage(cfg.max_retries, control, || {
                dst_backend.upload_session_chunk(&session, offset, Some(total_size), bytes.clone())
            })
            .await;

            match upload_res {
                Ok(maybe_file) => {
                    offset += len;
                    job.transferred_bytes = offset as i64;
                    if let Some(done) = maybe_file {
                        final_file = Some(done);
                    }
                    if last_emit.elapsed() >= Duration::from_millis(120) || offset >= total_size {
                        let elapsed = started.elapsed().as_secs_f64().max(0.001);
                        let speed = (offset as f64 / elapsed) as u64;
                        sink.on_progress(job, speed);
                        job.updated_at = chrono::Utc::now().to_rfc3339();
                        let _ = db.upsert_transfer_job(job);
                        last_emit = std::time::Instant::now();
                    }
                }
                Err(err) => {
                    let _ = dst_backend.abort_upload_session(&session).await;
                    return Err(err);
                }
            }
            drop(chunk);
        }
        final_file.ok_or_else(|| {
            AppError::Network("Upload session finished without returning destination metadata.".into())
        })?
    } else if total_size == 0 {
        while let Some(_chunk) = rx.recv().await {}
        dst_backend
            .upload_simple(
                &job.destination_folder_id,
                &job.source_name,
                &src_meta.mime_type,
                Bytes::new(),
            )
            .await
            .map_err(AppError::from)?
    } else {
        let progress_db = db.clone();
        let progress_sink = sink.clone();
        let progress_job = job.clone();
        let mut written = 0u64;
        let chunk_stream: BoxChunkStream = Box::pin(stream::unfold(
            (rx, started, std::time::Instant::now()),
            move |(mut rx, started, mut last_emit)| {
                let progress_db = progress_db.clone();
                let progress_sink = progress_sink.clone();
                let mut pj = progress_job.clone();
                async move {
                    let chunk = rx.recv().await?;
                    let data = chunk.data.clone();
                    written += data.len() as u64;
                    pj.transferred_bytes = written as i64;
                    if last_emit.elapsed() >= Duration::from_millis(120) || written >= total_size {
                        let elapsed = started.elapsed().as_secs_f64().max(0.001);
                        progress_sink.on_progress(&pj, (written as f64 / elapsed) as u64);
                        pj.updated_at = chrono::Utc::now().to_rfc3339();
                        let _ = progress_db.upsert_transfer_job(&pj);
                        last_emit = std::time::Instant::now();
                    }
                    drop(chunk);
                    Some((Ok(data), (rx, started, last_emit)))
                }
            },
        ));
        let uploaded = dst_backend
            .upload_stream(
                &job.destination_folder_id,
                &job.source_name,
                &src_meta.mime_type,
                Some(total_size),
                chunk_stream,
            )
            .await
            .map_err(AppError::from)?;
        job.transferred_bytes = total_size as i64;
        uploaded
    };

    let source_sha256 = producer
        .await
        .map_err(|e| AppError::Network(format!("source reader task panicked: {e}")))??;

    job.status = "Verifying".into();
    job.updated_at = chrono::Utc::now().to_rfc3339();
    db.upsert_transfer_job(job)?;
    sink.on_state(job);

    if let Some(dest_size) = dest_file.size {
        if dest_size != total_size {
            return Err(AppError::Network(format!(
                "Verification failed: expected {total_size} bytes, destination reports {dest_size} bytes."
            )));
        }
    }

    let note = verify_checksum_evidence(total_size, &source_sha256, &dest_file)?;
    Ok((dest_file, source_sha256, note))
}

pub async fn run_local_upload(
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
    partitions: Arc<PartitionManager>,
    budget: Arc<RamBudget>,
    sink: Arc<dyn TransferEventSink>,
    control: Arc<TransferControl>,
    mut job: TransferJobRecord,
    local_path: PathBuf,
    cfg: TransferConfig,
) -> Result<TransferJobRecord, AppError> {
    let dst_provider = job
        .destination_provider_id
        .clone()
        .ok_or_else(|| AppError::Invalid("Destination provider is required.".into()))?;
    let dst_backend = fs.get_backend(&dst_provider)?;
    if let Some(ref pid) = job.destination_partition_id {
        fs.ensure_partition_writable(pid)?;
        fs.verify_partition_scope(pid, &dst_provider, &job.destination_folder_id, &dst_backend)
            .await?;
    }

    let meta = tokio::fs::metadata(&local_path).await?;
    let total_size = meta.len();
    let reserved = if let Some(ref pid) = job.destination_partition_id {
        partitions.reserve_quota(pid, total_size as i64)?;
        total_size as i64
    } else {
        0
    };

    job.total_bytes = Some(total_size as i64);
    job.status = "Transferring".into();
    job.updated_at = chrono::Utc::now().to_rfc3339();
    db.upsert_transfer_job(&job)?;
    sink.on_state(&job);

    let chunk_size = cfg.chunk_size_bytes.max(64 * 1024).min(budget.capacity_bytes());
    let (tx, mut rx) = create_bounded_channel(3);
    let prod_budget = budget.clone();
    let prod_ctrl = control.clone();
    let path_clone = local_path.clone();

    let producer = tokio::spawn(async move {
        let mut file = tokio::fs::File::open(&path_clone).await?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; chunk_size];
        loop {
            prod_ctrl.wait_if_paused().await?;
            let n = file.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            let slice = Bytes::copy_from_slice(&buf[..n]);
            hasher.update(&slice);
            let buffered = prod_budget.allocate_chunk(slice).await?;
            if tx.send(buffered).await.is_err() {
                return Err(AppError::Cancelled);
            }
        }
        Ok::<String, AppError>(hex::encode(hasher.finalize()))
    });

    let started = std::time::Instant::now();
    let res: Result<CloudFile, AppError> = async {
        if total_size == 0 {
            while let Some(_c) = rx.recv().await {}
            return dst_backend
                .upload_simple(
                    &job.destination_folder_id,
                    &job.source_name,
                    "application/octet-stream",
                    Bytes::new(),
                )
                .await
                .map_err(AppError::from);
        }
        if dst_backend.capabilities().supports_resumable_upload {
            let session = dst_backend
                .start_upload_session(
                    &job.destination_folder_id,
                    &job.source_name,
                    "application/octet-stream",
                    Some(total_size),
                )
                .await
                .map_err(AppError::from)?;
            let mut offset = 0u64;
            let mut final_file = None;
            while let Some(chunk) = rx.recv().await {
                control.wait_if_paused().await?;
                let bytes = chunk.data.clone();
                let len = bytes.len() as u64;
                let maybe = retry_storage(cfg.max_retries, &control, || {
                    dst_backend.upload_session_chunk(
                        &session,
                        offset,
                        Some(total_size),
                        bytes.clone(),
                    )
                })
                .await?;
                offset += len;
                job.transferred_bytes = offset as i64;
                let elapsed = started.elapsed().as_secs_f64().max(0.001);
                sink.on_progress(&job, (offset as f64 / elapsed) as u64);
                if let Some(f) = maybe {
                    final_file = Some(f);
                }
                drop(chunk);
            }
            final_file.ok_or_else(|| AppError::Network("Upload session did not finalize.".into()))
        } else {
            let chunk_stream: BoxChunkStream = Box::pin(stream::unfold(rx, |mut rx| async move {
                let chunk = rx.recv().await?;
                let data = chunk.data.clone();
                drop(chunk);
                Some((Ok(data), rx))
            }));
            dst_backend
                .upload_stream(
                    &job.destination_folder_id,
                    &job.source_name,
                    "application/octet-stream",
                    Some(total_size),
                    chunk_stream,
                )
                .await
                .map_err(AppError::from)
        }
    }
    .await;

    match res {
        Ok(dest_file) => {
            let source_sha = producer
                .await
                .map_err(|e| AppError::Network(e.to_string()))??;
            let note = verify_checksum_evidence(total_size, &source_sha, &dest_file)?;
            release_reservation(&partitions, &job.destination_partition_id, reserved, total_size as i64)?;
            job.status = "Completed".into();
            job.transferred_bytes = total_size as i64;
            job.source_checksum = Some(source_sha);
            job.destination_checksum = dest_file.checksum;
            job.verification_note = Some(note);
            job.completed_at = Some(chrono::Utc::now().to_rfc3339());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            db.upsert_transfer_job(&job)?;
            sink.on_state(&job);
            Ok(job)
        }
        Err(err) => {
            let _ = release_reservation(&partitions, &job.destination_partition_id, reserved, 0);
            job.status = if matches!(err, AppError::Cancelled) {
                "Cancelled".into()
            } else {
                "Failed".into()
            };
            job.error_details = Some(err.to_string());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            let _ = db.upsert_transfer_job(&job);
            sink.on_state(&job);
            Err(err)
        }
    }
}

pub async fn run_local_download(
    db: Arc<Database>,
    fs: Arc<FilesystemService>,
    budget: Arc<RamBudget>,
    sink: Arc<dyn TransferEventSink>,
    control: Arc<TransferControl>,
    mut job: TransferJobRecord,
    save_path: PathBuf,
    cfg: TransferConfig,
) -> Result<TransferJobRecord, AppError> {
    let src_provider = job
        .source_provider_id
        .clone()
        .ok_or_else(|| AppError::Invalid("Source provider is required.".into()))?;
    let src_backend = fs.get_backend(&src_provider)?;
    let meta = src_backend
        .get_metadata(&job.source_item_id)
        .await
        .map_err(AppError::from)?;
    let total_size = meta
        .size
        .ok_or_else(|| AppError::Unsupported("Remote file has unknown size.".into()))?;

    job.total_bytes = Some(total_size as i64);
    job.status = "Transferring".into();
    job.updated_at = chrono::Utc::now().to_rfc3339();
    db.upsert_transfer_job(&job)?;
    sink.on_state(&job);

    let chunk_size = cfg.chunk_size_bytes.max(64 * 1024).min(budget.capacity_bytes());
    let (tx, mut rx) = create_bounded_channel(3);
    let prod_src = src_backend.clone();
    let prod_id = meta.id.clone();
    let prod_budget = budget.clone();
    let prod_ctrl = control.clone();
    let retries = cfg.max_retries;

    let producer = tokio::spawn(async move {
        let mut offset = 0u64;
        while offset < total_size {
            prod_ctrl.wait_if_paused().await?;
            let to_read = ((total_size - offset) as usize).min(chunk_size);
            let data = retry_storage(retries, &prod_ctrl, || {
                prod_src.read_range(&prod_id, offset, to_read)
            })
            .await?;
            if data.is_empty() {
                return Err(AppError::Network("Remote stream ended early.".into()));
            }
            offset += data.len() as u64;
            let buffered = prod_budget.allocate_chunk(data).await?;
            if tx.send(buffered).await.is_err() {
                return Err(AppError::Cancelled);
            }
        }
        Ok::<(), AppError>(())
    });

    let part_path = save_path.with_extension(format!(
        "{}.zerodisk.part",
        save_path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("tmp")
    ));
    let started = std::time::Instant::now();
    let write_res: Result<String, AppError> = async {
        let mut out = tokio::fs::File::create(&part_path).await?;
        let mut hasher = Sha256::new();
        let mut written = 0u64;
        while let Some(chunk) = rx.recv().await {
            control.wait_if_paused().await?;
            out.write_all(&chunk.data).await?;
            hasher.update(&chunk.data);
            written += chunk.data.len() as u64;
            job.transferred_bytes = written as i64;
            let elapsed = started.elapsed().as_secs_f64().max(0.001);
            sink.on_progress(&job, (written as f64 / elapsed) as u64);
            drop(chunk);
        }
        out.flush().await?;
        drop(out);
        if written != total_size {
            return Err(AppError::Network("Downloaded byte count mismatch.".into()));
        }
        if save_path.exists() {
            tokio::fs::remove_file(&save_path).await?;
        }
        tokio::fs::rename(&part_path, &save_path).await?;
        Ok(hex::encode(hasher.finalize()))
    }
    .await;

    match (producer.await, write_res) {
        (Ok(Ok(())), Ok(dest_sha)) => {
            if let (Some(src_sha), Some(alg)) = (&meta.checksum, &meta.checksum_algorithm) {
                if alg.eq_ignore_ascii_case("sha256") && !src_sha.eq_ignore_ascii_case(&dest_sha) {
                    return Err(AppError::Network("Downloaded SHA-256 checksum mismatch.".into()));
                }
            }
            job.status = "Completed".into();
            job.transferred_bytes = total_size as i64;
            job.source_checksum = meta.checksum;
            job.destination_checksum = Some(dest_sha);
            job.verification_note = Some(format!("Verified {total_size} downloaded bytes with SHA-256."));
            job.completed_at = Some(chrono::Utc::now().to_rfc3339());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            db.upsert_transfer_job(&job)?;
            sink.on_state(&job);
            Ok(job)
        }
        (prod_res, write_err) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            let err = match write_err {
                Err(e) => e,
                Ok(_) => match prod_res {
                    Ok(Err(e)) => e,
                    Err(e) => AppError::Network(e.to_string()),
                    Ok(Ok(())) => AppError::Network("Unknown download failure".into()),
                },
            };
            job.status = if matches!(err, AppError::Cancelled) {
                "Cancelled".into()
            } else {
                "Failed".into()
            };
            job.error_details = Some(err.to_string());
            job.updated_at = chrono::Utc::now().to_rfc3339();
            let _ = db.upsert_transfer_job(&job);
            sink.on_state(&job);
            Err(err)
        }
    }
}

fn verify_checksum_evidence(
    total_size: u64,
    source_sha256: &str,
    dest_file: &CloudFile,
) -> Result<String, AppError> {
    if let (Some(dest_sum), Some(alg)) = (&dest_file.checksum, &dest_file.checksum_algorithm) {
        if alg.eq_ignore_ascii_case("sha256") {
            if !dest_sum.eq_ignore_ascii_case(source_sha256) {
                return Err(AppError::Network(format!(
                    "SHA-256 mismatch after transfer (source {source_sha256} != destination {dest_sum})."
                )));
            }
            return Ok(format!("Verified {total_size} bytes and matching SHA-256 checksum."));
        }
        return Ok(format!(
            "Verified {total_size} transferred bytes (source SHA-256 {source_sha256}; destination exposes {alg} only)."
        ));
    }
    Ok(format!(
        "Verified {total_size} transferred bytes (destination provider does not expose a comparable SHA-256 checksum)."
    ))
}

fn release_reservation(
    partitions: &PartitionManager,
    partition_id: &Option<String>,
    reserved: i64,
    committed: i64,
) -> Result<(), AppError> {
    if let Some(pid) = partition_id {
        if reserved > 0 {
            partitions.release_and_commit_quota(pid, reserved, committed)?;
        }
    }
    Ok(())
}

async fn retry_storage<F, Fut, T>(
    max_retries: u32,
    control: &TransferControl,
    mut op: F,
) -> Result<T, AppError>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, StorageError>>,
{
    let mut attempt = 0u32;
    loop {
        if control.cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        match op().await {
            Ok(v) => return Ok(v),
            Err(err) => {
                let retryable = matches!(
                    err,
                    StorageError::Network(_)
                        | StorageError::Timeout(_)
                        | StorageError::RateLimited(_)
                );
                if !retryable || attempt >= max_retries {
                    return Err(err.into());
                }
                attempt += 1;
                let backoff = Duration::from_millis(200u64 * (1 << attempt.min(5)));
                tokio::select! {
                    _ = control.cancel.cancelled() => return Err(AppError::Cancelled),
                    _ = tokio::time::sleep(backoff) => {}
                }
            }
        }
    }
}
