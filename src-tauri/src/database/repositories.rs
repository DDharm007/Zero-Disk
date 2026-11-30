use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::AppError;
use crate::identity::{self, TerminalIdentity};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRecord {
    pub id: String,
    pub provider_type: String,
    pub display_name: String,
    pub account_identifier: String,
    pub connection_status: String,
    pub root_identifier: String,
    pub config_json: String,
    pub total_bytes: Option<i64>,
    pub used_bytes: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PartitionRecord {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub remote_root_id: String,
    pub remote_root_path: String,
    pub quota_bytes: i64,
    pub used_bytes: i64,
    pub reserved_bytes: i64,
    pub is_read_only: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteRecord {
    pub id: String,
    pub provider_id: String,
    pub remote_item_id: String,
    pub display_name: String,
    pub is_directory: bool,
    pub parent_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentItemRecord {
    pub id: i64,
    pub provider_id: String,
    pub remote_item_id: String,
    pub display_name: String,
    pub mime_type: String,
    pub is_directory: bool,
    pub parent_id: Option<String>,
    pub accessed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TransferJobRecord {
    pub id: String,
    pub job_kind: String,
    pub source_provider_id: Option<String>,
    pub source_item_id: String,
    pub source_name: String,
    pub destination_provider_id: Option<String>,
    pub destination_folder_id: String,
    pub destination_partition_id: Option<String>,
    pub total_bytes: Option<i64>,
    pub transferred_bytes: i64,
    pub status: String,
    pub error_details: Option<String>,
    pub source_checksum: Option<String>,
    pub destination_checksum: Option<String>,
    pub verification_note: Option<String>,
    pub resume_session_uri: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitOpRecord {
    pub id: String,
    pub provider_id: String,
    pub partition_id: Option<String>,
    pub op_kind: String,
    pub item_name: String,
    pub target_id: String,
    pub destination_id: Option<String>,
    pub mime_type: Option<String>,
    pub payload_path: Option<String>,
    pub extra_json: Option<String>,
    pub status: String,
    pub attempts: u32,
    pub max_attempts: u32,
    pub last_error: Option<String>,
    pub remote_item_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub committed_at: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String,
    pub language: String,
    pub chunk_size_bytes: u64,
    pub ram_buffer_bytes: u64,
    pub concurrent_transfers: u32,
    pub max_retries: u32,
    pub default_view_mode: String,
    pub sort_by: String,
    pub sort_direction: String,
    pub confirm_delete: bool,
    pub cache_ttl_seconds: u64,
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
    pub onedrive_client_id: Option<String>,
    #[serde(default)]
    pub dropbox_client_id: Option<String>,
    #[serde(default = "default_true")]
    pub auto_commit: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            language: "en".to_string(),
            chunk_size_bytes: 8 * 1024 * 1024,
            ram_buffer_bytes: 64 * 1024 * 1024,
            concurrent_transfers: 2,
            max_retries: 3,
            default_view_mode: "list".to_string(),
            sort_by: "name".to_string(),
            sort_direction: "asc".to_string(),
            confirm_delete: true,
            cache_ttl_seconds: 60,
            google_client_id: None,
            google_client_secret: None,
            onedrive_client_id: None,
            dropbox_client_id: None,
            auto_commit: true,
        }
    }
}

#[allow(dead_code)]
impl Database {
    pub fn load_or_create_terminal(&self, data_dir: &Path) -> Result<TerminalIdentity, AppError> {
        self.with_conn(|conn| {
            let existing: Option<TerminalIdentity> = conn
                .query_row(
                    "SELECT terminal_id, display_name FROM terminals WHERE id = 1",
                    [],
                    |row| {
                        Ok(TerminalIdentity {
                            terminal_id: row.get(0)?,
                            display_name: row.get(1)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;

            if let Some(identity) = existing {
                return Ok(identity);
            }

            let seeded = identity::load_or_create(data_dir)?;
            let now = chrono::Utc::now().to_rfc3339();
            conn.execute(
                "INSERT INTO terminals (id, terminal_id, display_name, created_at, updated_at) VALUES (1, ?1, ?2, ?3, ?4)",
                params![seeded.terminal_id, seeded.display_name, now, now],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;

            Ok(seeded)
        })
    }

    pub fn update_terminal_display_name(
        &self,
        data_dir: &Path,
        display_name: &str,
    ) -> Result<TerminalIdentity, AppError> {
        let validated =
            identity::validate_display_name(display_name).map_err(AppError::Invalid)?;
        let updated = self.with_conn(|conn| {
            let now = chrono::Utc::now().to_rfc3339();
            let changed = conn
                .execute(
                    "UPDATE terminals SET display_name = ?1, updated_at = ?2 WHERE id = 1",
                    params![validated, now],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            if changed == 0 {
                return Err(AppError::NotFound("terminal identity not initialized".into()));
            }
            conn.query_row(
                "SELECT terminal_id, display_name FROM terminals WHERE id = 1",
                [],
                |row| {
                    Ok(TerminalIdentity {
                        terminal_id: row.get(0)?,
                        display_name: row.get(1)?,
                    })
                },
            )
            .map_err(|e| AppError::Database(e.to_string()))
        })?;
        identity::save(data_dir, &updated)?;
        Ok(updated)
    }

    pub fn get_settings(&self) -> Result<AppSettings, AppError> {
        self.with_conn(|conn| {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM application_settings WHERE key = 'app_settings'",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?;
            match raw {
                Some(json) => serde_json::from_str::<AppSettings>(&json)
                    .map_err(|e| AppError::Database(e.to_string())),
                None => Ok(AppSettings::default()),
            }
        })
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<AppSettings, AppError> {
        validate_settings(settings)?;
        let json =
            serde_json::to_string(settings).map_err(|e| AppError::Database(e.to_string()))?;
        let now = chrono::Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value_json, updated_at) VALUES ('app_settings', ?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                params![json, now],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(settings.clone())
        })
    }

    pub fn upsert_provider(&self, provider: &ProviderRecord) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                r#"
                INSERT INTO providers (
                    id, provider_type, display_name, account_identifier, connection_status,
                    root_identifier, config_json, total_bytes, used_bytes, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(id) DO UPDATE SET
                    display_name = excluded.display_name,
                    connection_status = excluded.connection_status,
                    root_identifier = excluded.root_identifier,
                    config_json = excluded.config_json,
                    total_bytes = excluded.total_bytes,
                    used_bytes = excluded.used_bytes,
                    updated_at = excluded.updated_at
                "#,
                params![
                    provider.id,
                    provider.provider_type,
                    provider.display_name,
                    provider.account_identifier,
                    provider.connection_status,
                    provider.root_identifier,
                    provider.config_json,
                    provider.total_bytes,
                    provider.used_bytes,
                    provider.created_at,
                    provider.updated_at,
                ],
            )
            .map_err(|e| {
                let msg = e.to_string();
                if msg.contains("UNIQUE constraint failed") {
                    AppError::Conflict("This cloud account is already connected.".into())
                } else {
                    AppError::Database(msg)
                }
            })?;
            Ok(())
        })
    }

    pub fn list_providers(&self) -> Result<Vec<ProviderRecord>, AppError> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, provider_type, display_name, account_identifier, connection_status,
                            root_identifier, config_json, total_bytes, used_bytes, created_at, updated_at
                     FROM providers ORDER BY created_at ASC",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(ProviderRecord {
                        id: row.get(0)?,
                        provider_type: row.get(1)?,
                        display_name: row.get(2)?,
                        account_identifier: row.get(3)?,
                        connection_status: row.get(4)?,
                        root_identifier: row.get(5)?,
                        config_json: row.get(6)?,
                        total_bytes: row.get(7)?,
                        used_bytes: row.get(8)?,
                        created_at: row.get(9)?,
                        updated_at: row.get(10)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    }

    pub fn get_provider(&self, id: &str) -> Result<Option<ProviderRecord>, AppError> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, provider_type, display_name, account_identifier, connection_status,
                        root_identifier, config_json, total_bytes, used_bytes, created_at, updated_at
                 FROM providers WHERE id = ?1",
                params![id],
                |row| {
                    Ok(ProviderRecord {
                        id: row.get(0)?,
                        provider_type: row.get(1)?,
                        display_name: row.get(2)?,
                        account_identifier: row.get(3)?,
                        connection_status: row.get(4)?,
                        root_identifier: row.get(5)?,
                        config_json: row.get(6)?,
                        total_bytes: row.get(7)?,
                        used_bytes: row.get(8)?,
                        created_at: row.get(9)?,
                        updated_at: row.get(10)?,
                    })
                },
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn update_provider_status_and_quota(
        &self,
        id: &str,
        status: &str,
        total_bytes: Option<i64>,
        used_bytes: Option<i64>,
    ) -> Result<(), AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE providers SET connection_status = ?1, total_bytes = COALESCE(?2, total_bytes), used_bytes = COALESCE(?3, used_bytes), updated_at = ?4 WHERE id = ?5",
                params![status, total_bytes, used_bytes, now, id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn delete_provider(&self, id: &str) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute("DELETE FROM providers WHERE id = ?1", params![id])
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn create_partition(&self, partition: &PartitionRecord) -> Result<(), AppError> {
        if partition.quota_bytes <= 0 {
            return Err(AppError::Invalid("Partition quota must be greater than zero.".into()));
        }
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO partitions (id, name, provider_id, remote_root_id, remote_root_path, quota_bytes, used_bytes, reserved_bytes, is_read_only, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    partition.id,
                    partition.name,
                    partition.provider_id,
                    partition.remote_root_id,
                    partition.remote_root_path,
                    partition.quota_bytes,
                    partition.used_bytes,
                    partition.reserved_bytes,
                    i32::from(partition.is_read_only),
                    partition.created_at,
                    partition.updated_at,
                ],
            )
            .map_err(|e| {
                let msg = e.to_string();
                if msg.contains("UNIQUE constraint failed") {
                    AppError::Conflict("A partition with that name already exists.".into())
                } else {
                    AppError::Database(msg)
                }
            })?;
            Ok(())
        })
    }

    pub fn list_partitions(&self) -> Result<Vec<PartitionRecord>, AppError> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, name, provider_id, remote_root_id, remote_root_path, quota_bytes, used_bytes, reserved_bytes, is_read_only, created_at, updated_at
                     FROM partitions ORDER BY created_at ASC",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let rows = stmt
                .query_map([], map_partition_row)
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    }

    pub fn get_partition(&self, id: &str) -> Result<Option<PartitionRecord>, AppError> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, name, provider_id, remote_root_id, remote_root_path, quota_bytes, used_bytes, reserved_bytes, is_read_only, created_at, updated_at
                 FROM partitions WHERE id = ?1",
                params![id],
                map_partition_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn update_partition(&self, partition: &PartitionRecord) -> Result<(), AppError> {
        if partition.quota_bytes <= 0 || partition.used_bytes < 0 || partition.reserved_bytes < 0 {
            return Err(AppError::Invalid("Invalid partition quota or usage values.".into()));
        }
        self.with_conn(|conn| {
            let updated = conn
                .execute(
                    "UPDATE partitions SET name = ?1, remote_root_id = ?2, remote_root_path = ?3, quota_bytes = ?4, used_bytes = ?5, reserved_bytes = ?6, is_read_only = ?7, updated_at = ?8 WHERE id = ?9",
                    params![
                        partition.name,
                        partition.remote_root_id,
                        partition.remote_root_path,
                        partition.quota_bytes,
                        partition.used_bytes,
                        partition.reserved_bytes,
                        i32::from(partition.is_read_only),
                        partition.updated_at,
                        partition.id,
                    ],
                )
                .map_err(|e| {
                    let msg = e.to_string();
                    if msg.contains("UNIQUE constraint failed") {
                        AppError::Conflict("A partition with that name already exists.".into())
                    } else {
                        AppError::Database(msg)
                    }
                })?;
            if updated == 0 {
                return Err(AppError::NotFound("Partition not found.".into()));
            }
            Ok(())
        })
    }

    pub fn delete_partition(&self, id: &str) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute("DELETE FROM partitions WHERE id = ?1", params![id])
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn reserve_partition_quota(&self, partition_id: &str, bytes: i64) -> Result<PartitionRecord, AppError> {
        if bytes < 0 {
            return Err(AppError::Invalid("Reservation bytes cannot be negative.".into()));
        }
        self.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| AppError::Database(e.to_string()))?;
            let current: PartitionRecord = tx
                .query_row(
                    "SELECT id, name, provider_id, remote_root_id, remote_root_path, quota_bytes, used_bytes, reserved_bytes, is_read_only, created_at, updated_at
                     FROM partitions WHERE id = ?1",
                    params![partition_id],
                    map_partition_row,
                )
                .optional()
                .map_err(|e| AppError::Database(e.to_string()))?
                .ok_or_else(|| AppError::NotFound("Partition not found.".into()))?;

            if current.is_read_only {
                return Err(AppError::ReadOnly(format!("Partition '{}' is read-only.", current.name)));
            }
            let projected = current
                .used_bytes
                .saturating_add(current.reserved_bytes)
                .saturating_add(bytes);
            if projected > current.quota_bytes {
                return Err(AppError::QuotaExceeded(format!(
                    "Partition '{}' quota exceeded ({} bytes available, {} bytes required).",
                    current.name,
                    (current.quota_bytes - current.used_bytes - current.reserved_bytes).max(0),
                    bytes
                )));
            }
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute(
                "UPDATE partitions SET reserved_bytes = reserved_bytes + ?1, updated_at = ?2 WHERE id = ?3",
                params![bytes, now, partition_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            let updated = tx
                .query_row(
                    "SELECT id, name, provider_id, remote_root_id, remote_root_path, quota_bytes, used_bytes, reserved_bytes, is_read_only, created_at, updated_at
                     FROM partitions WHERE id = ?1",
                    params![partition_id],
                    map_partition_row,
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            tx.commit().map_err(|e| AppError::Database(e.to_string()))?;
            Ok(updated)
        })
    }

    pub fn release_partition_quota(
        &self,
        partition_id: &str,
        reserved_bytes: i64,
        committed_bytes: i64,
    ) -> Result<(), AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE partitions
                 SET reserved_bytes = MAX(0, reserved_bytes - ?1),
                     used_bytes = MAX(0, used_bytes + ?2),
                     updated_at = ?3
                 WHERE id = ?4",
                params![reserved_bytes.max(0), committed_bytes.max(0), now, partition_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn add_favorite(&self, fav: &FavoriteRecord) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO favorites (id, provider_id, remote_item_id, display_name, is_directory, parent_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(provider_id, remote_item_id) DO UPDATE SET display_name = excluded.display_name, parent_id = excluded.parent_id",
                params![
                    fav.id,
                    fav.provider_id,
                    fav.remote_item_id,
                    fav.display_name,
                    i32::from(fav.is_directory),
                    fav.parent_id,
                    fav.created_at,
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn list_favorites(&self) -> Result<Vec<FavoriteRecord>, AppError> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, provider_id, remote_item_id, display_name, is_directory, parent_id, created_at
                     FROM favorites ORDER BY created_at DESC",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(FavoriteRecord {
                        id: row.get(0)?,
                        provider_id: row.get(1)?,
                        remote_item_id: row.get(2)?,
                        display_name: row.get(3)?,
                        is_directory: row.get::<_, i32>(4)? != 0,
                        parent_id: row.get(5)?,
                        created_at: row.get(6)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    }

    pub fn remove_favorite(&self, provider_id: &str, remote_item_id: &str) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM favorites WHERE provider_id = ?1 AND remote_item_id = ?2",
                params![provider_id, remote_item_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn record_recent_item(
        &self,
        provider_id: &str,
        remote_item_id: &str,
        display_name: &str,
        mime_type: &str,
        is_directory: bool,
        parent_id: Option<&str>,
    ) -> Result<(), AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO recent_items (provider_id, remote_item_id, display_name, mime_type, is_directory, parent_id, accessed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(provider_id, remote_item_id) DO UPDATE SET
                   display_name = excluded.display_name,
                   mime_type = excluded.mime_type,
                   is_directory = excluded.is_directory,
                   parent_id = excluded.parent_id,
                   accessed_at = excluded.accessed_at",
                params![
                    provider_id,
                    remote_item_id,
                    display_name,
                    mime_type,
                    i32::from(is_directory),
                    parent_id,
                    now,
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            conn.execute(
                "DELETE FROM recent_items WHERE id NOT IN (SELECT id FROM recent_items ORDER BY accessed_at DESC LIMIT 100)",
                [],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn list_recent_items(&self, limit: usize) -> Result<Vec<RecentItemRecord>, AppError> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, provider_id, remote_item_id, display_name, mime_type, is_directory, parent_id, accessed_at
                     FROM recent_items ORDER BY accessed_at DESC LIMIT ?1",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let rows = stmt
                .query_map(params![limit as i64], |row| {
                    Ok(RecentItemRecord {
                        id: row.get(0)?,
                        provider_id: row.get(1)?,
                        remote_item_id: row.get(2)?,
                        display_name: row.get(3)?,
                        mime_type: row.get(4)?,
                        is_directory: row.get::<_, i32>(5)? != 0,
                        parent_id: row.get(6)?,
                        accessed_at: row.get(7)?,
                    })
                })
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    }

    pub fn upsert_transfer_job(&self, job: &TransferJobRecord) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                r#"
                INSERT INTO transfer_jobs (
                    id, job_kind, source_provider_id, source_item_id, source_name,
                    destination_provider_id, destination_folder_id, destination_partition_id,
                    total_bytes, transferred_bytes, status, error_details,
                    source_checksum, destination_checksum, verification_note,
                    resume_session_uri, created_at, updated_at, completed_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
                ON CONFLICT(id) DO UPDATE SET
                    total_bytes = excluded.total_bytes,
                    transferred_bytes = excluded.transferred_bytes,
                    status = excluded.status,
                    error_details = excluded.error_details,
                    source_checksum = excluded.source_checksum,
                    destination_checksum = excluded.destination_checksum,
                    verification_note = excluded.verification_note,
                    resume_session_uri = excluded.resume_session_uri,
                    updated_at = excluded.updated_at,
                    completed_at = excluded.completed_at
                "#,
                params![
                    job.id,
                    job.job_kind,
                    job.source_provider_id,
                    job.source_item_id,
                    job.source_name,
                    job.destination_provider_id,
                    job.destination_folder_id,
                    job.destination_partition_id,
                    job.total_bytes,
                    job.transferred_bytes,
                    job.status,
                    job.error_details,
                    job.source_checksum,
                    job.destination_checksum,
                    job.verification_note,
                    job.resume_session_uri,
                    job.created_at,
                    job.updated_at,
                    job.completed_at,
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn list_transfer_jobs(&self) -> Result<Vec<TransferJobRecord>, AppError> {
        self.with_conn(|conn| {
            let mut stmt = conn
                .prepare(
                    "SELECT id, job_kind, source_provider_id, source_item_id, source_name,
                            destination_provider_id, destination_folder_id, destination_partition_id,
                            total_bytes, transferred_bytes, status, error_details,
                            source_checksum, destination_checksum, verification_note,
                            resume_session_uri, created_at, updated_at, completed_at
                     FROM transfer_jobs ORDER BY created_at DESC",
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            let rows = stmt
                .query_map([], map_transfer_row)
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
            }
            Ok(out)
        })
    }

    pub fn get_transfer_job(&self, id: &str) -> Result<Option<TransferJobRecord>, AppError> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, job_kind, source_provider_id, source_item_id, source_name,
                        destination_provider_id, destination_folder_id, destination_partition_id,
                        total_bytes, transferred_bytes, status, error_details,
                        source_checksum, destination_checksum, verification_note,
                        resume_session_uri, created_at, updated_at, completed_at
                 FROM transfer_jobs WHERE id = ?1",
                params![id],
                map_transfer_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn clear_completed_transfers(&self) -> Result<usize, AppError> {
        self.with_conn(|conn| {
            conn.execute(
                "DELETE FROM transfer_jobs WHERE status IN ('Completed', 'Cancelled', 'Failed')",
                [],
            )
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn insert_commit_op(&self, op: &CommitOpRecord) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                r#"
                INSERT INTO commit_operations (
                    id, provider_id, partition_id, op_kind, item_name, target_id,
                    destination_id, mime_type, payload_path, extra_json, status,
                    attempts, max_attempts, last_error, remote_item_id,
                    created_at, updated_at, committed_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
                "#,
                params![
                    op.id,
                    op.provider_id,
                    op.partition_id,
                    op.op_kind,
                    op.item_name,
                    op.target_id,
                    op.destination_id,
                    op.mime_type,
                    op.payload_path,
                    op.extra_json,
                    op.status,
                    op.attempts as i64,
                    op.max_attempts as i64,
                    op.last_error,
                    op.remote_item_id,
                    op.created_at,
                    op.updated_at,
                    op.committed_at,
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn update_commit_op(&self, op: &CommitOpRecord) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute(
                r#"
                UPDATE commit_operations
                SET payload_path = ?2,
                    extra_json = ?3,
                    status = ?4,
                    attempts = ?5,
                    last_error = ?6,
                    remote_item_id = ?7,
                    updated_at = ?8,
                    committed_at = ?9
                WHERE id = ?1
                "#,
                params![
                    op.id,
                    op.payload_path,
                    op.extra_json,
                    op.status,
                    op.attempts as i64,
                    op.last_error,
                    op.remote_item_id,
                    op.updated_at,
                    op.committed_at,
                ],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(())
        })
    }

    pub fn get_commit_op(&self, id: &str) -> Result<Option<CommitOpRecord>, AppError> {
        self.with_conn(|conn| {
            conn.query_row(
                "SELECT id, provider_id, partition_id, op_kind, item_name, target_id,
                        destination_id, mime_type, payload_path, extra_json, status,
                        attempts, max_attempts, last_error, remote_item_id,
                        created_at, updated_at, committed_at
                 FROM commit_operations WHERE id = ?1",
                params![id],
                map_commit_op_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn list_commit_ops(
        &self,
        provider_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<CommitOpRecord>, AppError> {
        let cap = limit.clamp(1, 500) as i64;
        self.with_conn(|conn| {
            let mut out = Vec::new();
            if let Some(pid) = provider_id {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, provider_id, partition_id, op_kind, item_name, target_id,
                                destination_id, mime_type, payload_path, extra_json, status,
                                attempts, max_attempts, last_error, remote_item_id,
                                created_at, updated_at, committed_at
                         FROM commit_operations
                         WHERE provider_id = ?1
                         ORDER BY created_at DESC LIMIT ?2",
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let rows = stmt
                    .query_map(params![pid, cap], map_commit_op_row)
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for row in rows {
                    out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
                }
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, provider_id, partition_id, op_kind, item_name, target_id,
                                destination_id, mime_type, payload_path, extra_json, status,
                                attempts, max_attempts, last_error, remote_item_id,
                                created_at, updated_at, committed_at
                         FROM commit_operations
                         ORDER BY created_at DESC LIMIT ?1",
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let rows = stmt
                    .query_map(params![cap], map_commit_op_row)
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for row in rows {
                    out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
                }
            }
            Ok(out)
        })
    }

    pub fn list_pending_commit_ops(
        &self,
        provider_id: Option<&str>,
    ) -> Result<Vec<CommitOpRecord>, AppError> {
        self.with_conn(|conn| {
            let mut out = Vec::new();
            if let Some(pid) = provider_id {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, provider_id, partition_id, op_kind, item_name, target_id,
                                destination_id, mime_type, payload_path, extra_json, status,
                                attempts, max_attempts, last_error, remote_item_id,
                                created_at, updated_at, committed_at
                         FROM commit_operations
                         WHERE provider_id = ?1 AND status IN ('staged', 'retrying', 'failed')
                         ORDER BY created_at ASC",
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let rows = stmt
                    .query_map(params![pid], map_commit_op_row)
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for row in rows {
                    out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
                }
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT id, provider_id, partition_id, op_kind, item_name, target_id,
                                destination_id, mime_type, payload_path, extra_json, status,
                                attempts, max_attempts, last_error, remote_item_id,
                                created_at, updated_at, committed_at
                         FROM commit_operations
                         WHERE status IN ('staged', 'retrying', 'failed')
                         ORDER BY created_at ASC",
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                let rows = stmt
                    .query_map([], map_commit_op_row)
                    .map_err(|e| AppError::Database(e.to_string()))?;
                for row in rows {
                    out.push(row.map_err(|e| AppError::Database(e.to_string()))?);
                }
            }
            Ok(out)
        })
    }

    pub fn delete_commit_op(&self, id: &str) -> Result<Option<CommitOpRecord>, AppError> {
        let existing = self.get_commit_op(id)?;
        if existing.is_some() {
            self.with_conn(|conn| {
                conn.execute("DELETE FROM commit_operations WHERE id = ?1", params![id])
                    .map_err(|e| AppError::Database(e.to_string()))?;
                Ok(())
            })?;
        }
        Ok(existing)
    }

    pub fn clear_committed_ops(&self, provider_id: Option<&str>) -> Result<usize, AppError> {
        self.with_conn(|conn| {
            if let Some(pid) = provider_id {
                conn.execute(
                    "DELETE FROM commit_operations WHERE provider_id = ?1 AND status = 'committed'",
                    params![pid],
                )
            } else {
                conn.execute("DELETE FROM commit_operations WHERE status = 'committed'", [])
            }
            .map_err(|e| AppError::Database(e.to_string()))
        })
    }

    pub fn recover_interrupted_state(&self) -> Result<usize, AppError> {
        let now = chrono::Utc::now().to_rfc3339();
        self.with_conn(|conn| {
            let tx = conn.transaction().map_err(|e| AppError::Database(e.to_string()))?;
            let affected = tx
                .execute(
                    "UPDATE transfer_jobs
                     SET status = 'Failed',
                         error_details = COALESCE(error_details, 'Interrupted by application shutdown'),
                         updated_at = ?1
                     WHERE status IN ('Queued', 'Preparing', 'Transferring', 'Paused', 'Retrying', 'Verifying')",
                    params![now],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "UPDATE commit_operations
                 SET status = 'retrying',
                     last_error = COALESCE(last_error, 'Interrupted mid-commit; queued for retry'),
                     updated_at = ?1
                 WHERE status = 'committing'",
                params![now],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "UPDATE partitions SET reserved_bytes = 0, updated_at = ?1 WHERE reserved_bytes != 0",
                params![now],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.commit().map_err(|e| AppError::Database(e.to_string()))?;
            Ok(affected)
        })
    }
}

fn validate_settings(settings: &AppSettings) -> Result<(), AppError> {
    if !matches!(settings.theme.as_str(), "system" | "light" | "dark") {
        return Err(AppError::Invalid("Theme must be 'system', 'light', or 'dark'.".into()));
    }
    if settings.chunk_size_bytes < 256 * 1024 || settings.chunk_size_bytes > 64 * 1024 * 1024 {
        return Err(AppError::Invalid(
            "Chunk size must be between 256 KB and 64 MB.".into(),
        ));
    }
    if settings.ram_buffer_bytes < settings.chunk_size_bytes
        || settings.ram_buffer_bytes > 512 * 1024 * 1024
    {
        return Err(AppError::Invalid(
            "RAM buffer must be at least chunk size and at most 512 MB.".into(),
        ));
    }
    if settings.concurrent_transfers == 0 || settings.concurrent_transfers > 8 {
        return Err(AppError::Invalid(
            "Concurrent transfers must be between 1 and 8.".into(),
        ));
    }
    if settings.max_retries > 10 {
        return Err(AppError::Invalid("Max retries cannot exceed 10.".into()));
    }
    if !matches!(settings.default_view_mode.as_str(), "list" | "grid" | "columns") {
        return Err(AppError::Invalid("Invalid default view mode.".into()));
    }
    Ok(())
}

fn map_partition_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PartitionRecord> {
    Ok(PartitionRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        provider_id: row.get(2)?,
        remote_root_id: row.get(3)?,
        remote_root_path: row.get(4)?,
        quota_bytes: row.get(5)?,
        used_bytes: row.get(6)?,
        reserved_bytes: row.get(7)?,
        is_read_only: row.get::<_, i32>(8)? != 0,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn map_commit_op_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CommitOpRecord> {
    Ok(CommitOpRecord {
        id: row.get(0)?,
        provider_id: row.get(1)?,
        partition_id: row.get(2)?,
        op_kind: row.get(3)?,
        item_name: row.get(4)?,
        target_id: row.get(5)?,
        destination_id: row.get(6)?,
        mime_type: row.get(7)?,
        payload_path: row.get(8)?,
        extra_json: row.get(9)?,
        status: row.get(10)?,
        attempts: row.get::<_, i64>(11)?.max(0) as u32,
        max_attempts: row.get::<_, i64>(12)?.max(1) as u32,
        last_error: row.get(13)?,
        remote_item_id: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        committed_at: row.get(17)?,
    })
}

fn map_transfer_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TransferJobRecord> {
    Ok(TransferJobRecord {
        id: row.get(0)?,
        job_kind: row.get(1)?,
        source_provider_id: row.get(2)?,
        source_item_id: row.get(3)?,
        source_name: row.get(4)?,
        destination_provider_id: row.get(5)?,
        destination_folder_id: row.get(6)?,
        destination_partition_id: row.get(7)?,
        total_bytes: row.get(8)?,
        transferred_bytes: row.get(9)?,
        status: row.get(10)?,
        error_details: row.get(11)?,
        source_checksum: row.get(12)?,
        destination_checksum: row.get(13)?,
        verification_note: row.get(14)?,
        resume_session_uri: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
        completed_at: row.get(18)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "zerodisk-{}-{}",
            label,
            uuid::Uuid::new_v4().simple()
        ))
    }

    fn sample_provider(id: &str, account: &str) -> ProviderRecord {
        let now = chrono::Utc::now().to_rfc3339();
        ProviderRecord {
            id: id.into(),
            provider_type: "google_drive".into(),
            display_name: "Work Drive".into(),
            account_identifier: account.into(),
            connection_status: "connected".into(),
            root_identifier: "root".into(),
            config_json: "{}".into(),
            total_bytes: Some(1_000_000_000),
            used_bytes: Some(250_000_000),
            created_at: now.clone(),
            updated_at: now,
        }
    }

    #[test]
    fn persists_terminal_providers_partitions_favorites_and_transfers_across_restarts() {
        let dir = temp_dir("db-restart");
        let db_path = dir.join("zerodisk.db");

        let db1 = Database::open(&db_path).expect("open db1");
        let term1 = db1.load_or_create_terminal(&dir).expect("create terminal");
        let renamed = db1
            .update_terminal_display_name(&dir, "Main Studio")
            .expect("rename");
        assert_eq!(renamed.terminal_id, term1.terminal_id);
        assert_eq!(renamed.display_name, "Main Studio");

        let prov = sample_provider("prov-1", "alice@example.com");
        db1.upsert_provider(&prov).expect("insert provider");

        let now = chrono::Utc::now().to_rfc3339();
        let part = PartitionRecord {
            id: "part-1".into(),
            name: "Work".into(),
            provider_id: "prov-1".into(),
            remote_root_id: "root".into(),
            remote_root_path: "/".into(),
            quota_bytes: 500_000_000,
            used_bytes: 100_000_000,
            reserved_bytes: 0,
            is_read_only: false,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        db1.create_partition(&part).expect("create partition");

        db1.add_favorite(&FavoriteRecord {
            id: "fav-1".into(),
            provider_id: "prov-1".into(),
            remote_item_id: "folder-9".into(),
            display_name: "Specs".into(),
            is_directory: true,
            parent_id: Some("root".into()),
            created_at: now.clone(),
        })
        .expect("add favorite");

        db1.upsert_transfer_job(&TransferJobRecord {
            id: "job-1".into(),
            job_kind: "cross_provider".into(),
            source_provider_id: Some("prov-1".into()),
            source_item_id: "file-1".into(),
            source_name: "archive.zip".into(),
            destination_provider_id: Some("prov-1".into()),
            destination_folder_id: "folder-9".into(),
            destination_partition_id: Some("part-1".into()),
            total_bytes: Some(2048),
            transferred_bytes: 1024,
            status: "Transferring".into(),
            error_details: None,
            source_checksum: None,
            destination_checksum: None,
            verification_note: None,
            resume_session_uri: None,
            created_at: now.clone(),
            updated_at: now,
            completed_at: None,
        })
        .expect("insert transfer");
        drop(db1);

        let db2 = Database::open(&db_path).expect("reopen db2");
        let term2 = db2.load_or_create_terminal(&dir).expect("reload terminal");
        assert_eq!(term2, renamed);
        assert_eq!(db2.list_providers().unwrap().len(), 1);
        assert_eq!(db2.list_partitions().unwrap().len(), 1);
        assert_eq!(db2.list_favorites().unwrap().len(), 1);

        let recovered = db2.recover_interrupted_state().unwrap();
        assert_eq!(recovered, 1);
        let job = db2.get_transfer_job("job-1").unwrap().unwrap();
        assert_eq!(job.status, "Failed");
        assert_eq!(
            job.error_details.as_deref(),
            Some("Interrupted by application shutdown")
        );

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn enforces_duplicate_providers_quota_constraints_and_cascades() {
        let db = Database::open_in_memory().expect("open memory db");
        db.upsert_provider(&sample_provider("prov-1", "alice@example.com"))
            .unwrap();

        let duplicate = sample_provider("prov-2", "alice@example.com");
        assert!(matches!(
            db.upsert_provider(&duplicate),
            Err(AppError::Conflict(_))
        ));

        let now = chrono::Utc::now().to_rfc3339();
        let bad_part = PartitionRecord {
            id: "part-bad".into(),
            name: "Zero".into(),
            provider_id: "prov-1".into(),
            remote_root_id: "root".into(),
            remote_root_path: "/".into(),
            quota_bytes: 0,
            used_bytes: 0,
            reserved_bytes: 0,
            is_read_only: false,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        assert!(matches!(
            db.create_partition(&bad_part),
            Err(AppError::Invalid(_))
        ));

        let good_part = PartitionRecord {
            quota_bytes: 1000,
            used_bytes: 600,
            ..bad_part
        };
        db.create_partition(&good_part).unwrap();
        assert!(matches!(
            db.reserve_partition_quota("part-bad", 500),
            Err(AppError::QuotaExceeded(_))
        ));
        let reserved = db.reserve_partition_quota("part-bad", 400).unwrap();
        assert_eq!(reserved.reserved_bytes, 400);

        db.delete_provider("prov-1").unwrap();
        assert!(db.list_partitions().unwrap().is_empty());
    }

    #[test]
    fn migrates_legacy_identity_json_and_persists_settings() {
        let dir = temp_dir("legacy-id");
        let legacy = identity::load_or_create(&dir).expect("create legacy json");
        let db = Database::open(&dir.join("zerodisk.db")).expect("open db");
        let loaded = db.load_or_create_terminal(&dir).expect("load into db");
        assert_eq!(loaded, legacy);

        let mut settings = AppSettings::default();
        settings.theme = "dark".into();
        settings.concurrent_transfers = 4;
        db.save_settings(&settings).unwrap();
        assert_eq!(db.get_settings().unwrap(), settings);

        let _ = std::fs::remove_dir_all(dir);
    }
}
