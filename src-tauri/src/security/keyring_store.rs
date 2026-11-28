use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::errors::AppError;

const KEYRING_SERVICE: &str = "com.zerodisk.app";

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StoredCredentials {
    OAuth {
        access_token: String,
        refresh_token: Option<String>,
        expires_at_epoch_secs: Option<i64>,
        token_type: String,
    },
    Basic {
        username: String,
        password: String,
    },
}

impl fmt::Debug for StoredCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::OAuth {
                expires_at_epoch_secs,
                token_type,
                ..
            } => f
                .debug_struct("StoredCredentials::OAuth")
                .field("access_token", &"[REDACTED]")
                .field("refresh_token", &"[REDACTED]")
                .field("expires_at_epoch_secs", expires_at_epoch_secs)
                .field("token_type", token_type)
                .finish(),
            Self::Basic { username, .. } => f
                .debug_struct("StoredCredentials::Basic")
                .field("username", username)
                .field("password", &"[REDACTED]")
                .finish(),
        }
    }
}

pub trait SecretStore: Send + Sync {
    fn set_credentials(&self, key: &str, creds: &StoredCredentials) -> Result<(), AppError>;
    fn get_credentials(&self, key: &str) -> Result<Option<StoredCredentials>, AppError>;
    fn delete_credentials(&self, key: &str) -> Result<(), AppError>;
}

pub struct OsKeyringStore;

impl SecretStore for OsKeyringStore {
    fn set_credentials(&self, key: &str, creds: &StoredCredentials) -> Result<(), AppError> {
        let json = serde_json::to_string(creds)
            .map_err(|e| AppError::Security(format!("failed to serialize credentials: {e}")))?;
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|e| AppError::Security(format!("keyring entry error: {e}")))?;
        entry
            .set_password(&json)
            .map_err(|e| AppError::Security(format!("failed to save credential in OS keyring: {e}")))
    }

    fn get_credentials(&self, key: &str) -> Result<Option<StoredCredentials>, AppError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|e| AppError::Security(format!("keyring entry error: {e}")))?;
        match entry.get_password() {
            Ok(raw) => {
                let creds = serde_json::from_str::<StoredCredentials>(&raw)
                    .map_err(|e| AppError::Security(format!("invalid keyring payload: {e}")))?;
                Ok(Some(creds))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(AppError::Security(format!(
                "failed to read credential from OS keyring: {e}"
            ))),
        }
    }

    fn delete_credentials(&self, key: &str) -> Result<(), AppError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|e| AppError::Security(format!("keyring entry error: {e}")))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::Security(format!(
                "failed to delete credential from OS keyring: {e}"
            ))),
        }
    }
}

#[derive(Default)]
#[allow(dead_code)]
pub struct MemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}

impl SecretStore for MemorySecretStore {
    fn set_credentials(&self, key: &str, creds: &StoredCredentials) -> Result<(), AppError> {
        let json = serde_json::to_string(creds)
            .map_err(|e| AppError::Security(e.to_string()))?;
        self.entries
            .lock()
            .map_err(|_| AppError::Lock)?
            .insert(key.to_string(), json);
        Ok(())
    }

    fn get_credentials(&self, key: &str) -> Result<Option<StoredCredentials>, AppError> {
        let guard = self.entries.lock().map_err(|_| AppError::Lock)?;
        match guard.get(key) {
            Some(raw) => Ok(Some(
                serde_json::from_str(raw).map_err(|e| AppError::Security(e.to_string()))?,
            )),
            None => Ok(None),
        }
    }

    fn delete_credentials(&self, key: &str) -> Result<(), AppError> {
        self.entries.lock().map_err(|_| AppError::Lock)?.remove(key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_redacts_secrets_and_memory_store_round_trips() {
        let creds = StoredCredentials::OAuth {
            access_token: "ya29.super-secret-token".into(),
            refresh_token: Some("1//secret-refresh".into()),
            expires_at_epoch_secs: Some(9999999),
            token_type: "Bearer".into(),
        };
        let debug_text = format!("{creds:?}");
        assert!(!debug_text.contains("super-secret-token"));
        assert!(!debug_text.contains("secret-refresh"));
        assert!(debug_text.contains("[REDACTED]"));

        let store = MemorySecretStore::default();
        store.set_credentials("prov-1", &creds).unwrap();
        assert_eq!(store.get_credentials("prov-1").unwrap(), Some(creds));
        store.delete_credentials("prov-1").unwrap();
        assert_eq!(store.get_credentials("prov-1").unwrap(), None);
    }
}
