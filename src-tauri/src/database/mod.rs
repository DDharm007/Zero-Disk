pub mod migrations;
pub mod repositories;

use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::errors::AppError;

pub const DB_FILENAME: &str = "zerodisk.db";

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path).map_err(|e| AppError::Database(e.to_string()))?;
        Self::configure_and_migrate(conn, false)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, AppError> {
        let conn = Connection::open_in_memory().map_err(|e| AppError::Database(e.to_string()))?;
        Self::configure_and_migrate(conn, true)
    }

    fn configure_and_migrate(mut conn: Connection, in_memory: bool) -> Result<Self, AppError> {
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")
            .map_err(|e| AppError::Database(e.to_string()))?;
        if !in_memory {
            conn.execute_batch("PRAGMA journal_mode = WAL;")
                .map_err(|e| AppError::Database(e.to_string()))?;
        }
        migrations::run_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn with_conn<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Lock)?;
        f(&mut conn)
    }

    #[allow(dead_code)]
    pub fn checkpoint(&self) -> Result<(), AppError> {
        self.with_conn(|conn| {
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .map_err(|e| AppError::Database(e.to_string()))
        })
    }
}
