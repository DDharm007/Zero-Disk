use rusqlite::Connection;

use crate::errors::AppError;

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "001_initial_schema",
        sql: r#"
CREATE TABLE IF NOT EXISTS terminals (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    terminal_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    provider_type TEXT NOT NULL,
    display_name TEXT NOT NULL,
    account_identifier TEXT NOT NULL,
    connection_status TEXT NOT NULL,
    root_identifier TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    total_bytes INTEGER,
    used_bytes INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(provider_type, account_identifier)
);

CREATE TABLE IF NOT EXISTS partitions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    remote_root_id TEXT NOT NULL,
    remote_root_path TEXT NOT NULL DEFAULT '/',
    quota_bytes INTEGER NOT NULL CHECK (quota_bytes > 0),
    used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
    reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
    is_read_only INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    remote_item_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    is_directory INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(provider_id, remote_item_id)
);

CREATE TABLE IF NOT EXISTS recent_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    remote_item_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    is_directory INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    accessed_at TEXT NOT NULL,
    UNIQUE(provider_id, remote_item_id)
);

CREATE TABLE IF NOT EXISTS transfer_jobs (
    id TEXT PRIMARY KEY,
    job_kind TEXT NOT NULL,
    source_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
    source_item_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    destination_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
    destination_folder_id TEXT NOT NULL,
    destination_partition_id TEXT REFERENCES partitions(id) ON DELETE SET NULL,
    total_bytes INTEGER,
    transferred_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    error_details TEXT,
    source_checksum TEXT,
    destination_checksum TEXT,
    verification_note TEXT,
    resume_session_uri TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS application_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"#,
    },
    Migration {
        version: 2,
        name: "002_indexes_and_constraints",
        sql: r#"
CREATE INDEX IF NOT EXISTS idx_partitions_provider ON partitions(provider_id);
CREATE INDEX IF NOT EXISTS idx_favorites_provider ON favorites(provider_id);
CREATE INDEX IF NOT EXISTS idx_recent_accessed_at ON recent_items(accessed_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status_created ON transfer_jobs(status, created_at DESC);
"#,
    },
    Migration {
        version: 3,
        name: "003_agentic_commits",
        sql: r#"
CREATE TABLE IF NOT EXISTS commit_operations (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    partition_id TEXT,
    op_kind TEXT NOT NULL,
    item_name TEXT NOT NULL,
    target_id TEXT NOT NULL,
    destination_id TEXT,
    mime_type TEXT,
    payload_path TEXT,
    extra_json TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    last_error TEXT,
    remote_item_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    committed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_commit_ops_status ON commit_operations(provider_id, status, created_at ASC);
"#,
    },
];

pub fn run_migrations(conn: &mut Connection) -> Result<(), AppError> {
    run_migration_list(conn, MIGRATIONS)
}

pub fn run_migration_list(conn: &mut Connection, list: &[Migration]) -> Result<(), AppError> {
    conn.execute_batch(
        r#"
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
);
"#,
    )
    .map_err(|e| AppError::Database(e.to_string()))?;

    let current_version: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|e| AppError::Database(e.to_string()))?;

    for migration in list {
        if migration.version <= current_version {
            continue;
        }
        let tx = conn
            .transaction()
            .map_err(|e| AppError::Database(e.to_string()))?;
        tx.execute_batch(migration.sql).map_err(|e| {
            AppError::Database(format!(
                "migration {} ({}) failed: {e}",
                migration.version, migration.name
            ))
        })?;
        let now = chrono::Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![migration.version, migration.name, now],
        )
        .map_err(|e| AppError::Database(e.to_string()))?;
        tx.commit().map_err(|e| AppError::Database(e.to_string()))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_failure_rolls_back_atomically() {
        let mut conn = Connection::open_in_memory().expect("open memory db");
        run_migration_list(&mut conn, &MIGRATIONS[..1]).expect("apply v1");

        let bad_v2 = [
            MIGRATIONS[0],
            Migration {
                version: 2,
                name: "002_broken",
                sql: "CREATE TABLE test_ok (id INTEGER PRIMARY KEY); INVALID SQL SYNTAX HERE;",
            },
        ];
        let err = run_migration_list(&mut conn, &bad_v2).expect_err("v2 must fail");
        assert!(err.to_string().contains("002_broken"));

        let version: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(version, 1);

        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='test_ok'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(exists, 0);
    }

    #[test]
    fn upgrades_from_v1_to_v2_preserving_data() {
        let mut conn = Connection::open_in_memory().expect("open memory db");
        run_migration_list(&mut conn, &MIGRATIONS[..1]).expect("apply v1");

        conn.execute(
            "INSERT INTO terminals (id, terminal_id, display_name, created_at, updated_at) VALUES (1, 'ZD-TERM-1234ABCD', 'Desk', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();

        run_migration_list(&mut conn, MIGRATIONS).expect("upgrade to v3");
        let version: i64 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(version, 3);

        let commit_table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='commit_operations'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(commit_table_exists, 1);

        let name: String = conn
            .query_row("SELECT display_name FROM terminals WHERE id = 1", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(name, "Desk");
    }
}
