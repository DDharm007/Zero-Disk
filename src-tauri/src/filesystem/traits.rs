use std::pin::Pin;

use async_trait::async_trait;
use bytes::Bytes;
use futures_util::Stream;

pub type BoxChunkStream = Pin<Box<dyn Stream<Item = Result<Bytes, StorageError>> + Send>>;

use crate::errors::AppError;
use crate::filesystem::model::{
    CloudFile, DirectoryPage, ProviderCapabilities, ProviderType, StorageQuota, UploadSession,
};

#[derive(Debug, thiserror::Error)]
#[allow(dead_code)]
pub enum StorageError {
    #[error("item not found: {0}")]
    NotFound(String),
    #[error("authentication expired or unauthorized: {0}")]
    Unauthorized(String),
    #[error("permission denied: {0}")]
    Forbidden(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("provider storage quota exceeded: {0}")]
    QuotaExceeded(String),
    #[error("provider rate limit reached: {0}")]
    RateLimited(String),
    #[error("operation unsupported by provider: {0}")]
    Unsupported(String),
    #[error("provider request timed out: {0}")]
    Timeout(String),
    #[error("network failure: {0}")]
    Network(String),
    #[error("invalid request: {0}")]
    Invalid(String),
    #[error("provider error: {0}")]
    Provider(String),
}

impl From<StorageError> for AppError {
    fn from(value: StorageError) -> Self {
        match value {
            StorageError::NotFound(m) => AppError::NotFound(m),
            StorageError::Unauthorized(m) => AppError::Unauthorized(m),
            StorageError::Forbidden(m) => AppError::Forbidden(m),
            StorageError::Conflict(m) => AppError::Conflict(m),
            StorageError::QuotaExceeded(m) => AppError::QuotaExceeded(m),
            StorageError::RateLimited(m) => AppError::RateLimited(m),
            StorageError::Unsupported(m) => AppError::Unsupported(m),
            StorageError::Timeout(m) => AppError::Network(m),
            StorageError::Network(m) => AppError::Network(m),
            StorageError::Invalid(m) => AppError::Invalid(m),
            StorageError::Provider(m) => AppError::Network(m),
        }
    }
}

#[async_trait]
#[allow(dead_code)]
pub trait StorageBackend: Send + Sync {
    fn provider_type(&self) -> ProviderType;
    fn capabilities(&self) -> ProviderCapabilities;

    async fn get_quota(&self) -> Result<StorageQuota, StorageError>;

    async fn list_dir(
        &self,
        directory_id: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError>;

    async fn list_trash(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError>;

    async fn get_metadata(&self, item_id: &str) -> Result<CloudFile, StorageError>;

    async fn read_range(
        &self,
        item_id: &str,
        offset: u64,
        length: usize,
    ) -> Result<Bytes, StorageError>;

    async fn create_directory(
        &self,
        parent_id: &str,
        name: &str,
    ) -> Result<CloudFile, StorageError>;

    async fn upload_simple(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        data: Bytes,
    ) -> Result<CloudFile, StorageError>;

    async fn start_upload_session(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        total_size: Option<u64>,
    ) -> Result<UploadSession, StorageError>;

    async fn upload_session_chunk(
        &self,
        session: &UploadSession,
        offset: u64,
        total_size: Option<u64>,
        chunk: Bytes,
    ) -> Result<Option<CloudFile>, StorageError>;

    async fn abort_upload_session(&self, session: &UploadSession) -> Result<(), StorageError>;

    async fn upload_stream(
        &self,
        parent_id: &str,
        name: &str,
        mime_type: &str,
        _total_size: Option<u64>,
        mut stream: BoxChunkStream,
    ) -> Result<CloudFile, StorageError> {
        use futures_util::StreamExt;
        let mut collected = Vec::new();
        while let Some(chunk) = stream.next().await {
            collected.extend_from_slice(&chunk?);
        }
        self.upload_simple(parent_id, name, mime_type, Bytes::from(collected))
            .await
    }

    async fn rename(&self, item_id: &str, new_name: &str) -> Result<CloudFile, StorageError>;

    async fn delete(&self, item_id: &str, permanent: bool) -> Result<(), StorageError>;

    async fn restore(&self, item_id: &str) -> Result<CloudFile, StorageError>;

    async fn move_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
    ) -> Result<CloudFile, StorageError>;

    async fn copy_item(
        &self,
        item_id: &str,
        destination_parent_id: &str,
        new_name: Option<&str>,
    ) -> Result<CloudFile, StorageError>;

    async fn search(
        &self,
        query: &str,
        scope_folder_id: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<DirectoryPage, StorageError>;

    async fn export_item(
        &self,
        item_id: &str,
        target_mime_type: &str,
    ) -> Result<Bytes, StorageError>;
}
