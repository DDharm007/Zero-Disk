use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::filesystem::model::{CloudFile, DirectoryPage};

const MAX_DIR_ENTRIES: usize = 512;
#[allow(dead_code)]
const MAX_META_ENTRIES: usize = 2048;

#[derive(Clone)]
struct CachedEntry<T> {
    value: T,
    inserted_at: Instant,
}

pub struct MetadataCache {
    dir_pages: Mutex<HashMap<String, CachedEntry<DirectoryPage>>>,
    item_meta: Mutex<HashMap<String, CachedEntry<CloudFile>>>,
}

impl Default for MetadataCache {
    fn default() -> Self {
        Self::new()
    }
}

impl MetadataCache {
    pub fn new() -> Self {
        Self {
            dir_pages: Mutex::new(HashMap::new()),
            item_meta: Mutex::new(HashMap::new()),
        }
    }

    pub fn dir_key(provider_id: &str, directory_id: &str, cursor: Option<&str>, limit: usize) -> String {
        format!(
            "{provider_id}::{directory_id}::{}::{limit}",
            cursor.unwrap_or("")
        )
    }

    #[allow(dead_code)]
    pub fn meta_key(provider_id: &str, item_id: &str) -> String {
        format!("{provider_id}::{item_id}")
    }

    pub fn get_dir(&self, key: &str, ttl: Duration) -> Option<DirectoryPage> {
        if ttl.is_zero() {
            return None;
        }
        let mut guard = self.dir_pages.lock().ok()?;
        let entry = guard.get(key)?;
        if entry.inserted_at.elapsed() <= ttl {
            Some(entry.value.clone())
        } else {
            guard.remove(key);
            None
        }
    }

    pub fn put_dir(&self, key: String, page: DirectoryPage) {
        if let Ok(mut guard) = self.dir_pages.lock() {
            if guard.len() >= MAX_DIR_ENTRIES {
                guard.clear();
            }
            guard.insert(
                key,
                CachedEntry {
                    value: page,
                    inserted_at: Instant::now(),
                },
            );
        }
    }

    #[allow(dead_code)]
    pub fn get_meta(&self, key: &str, ttl: Duration) -> Option<CloudFile> {
        if ttl.is_zero() {
            return None;
        }
        let mut guard = self.item_meta.lock().ok()?;
        let entry = guard.get(key)?;
        if entry.inserted_at.elapsed() <= ttl {
            Some(entry.value.clone())
        } else {
            guard.remove(key);
            None
        }
    }

    #[allow(dead_code)]
    pub fn put_meta(&self, key: String, item: CloudFile) {
        if let Ok(mut guard) = self.item_meta.lock() {
            if guard.len() >= MAX_META_ENTRIES {
                guard.clear();
            }
            guard.insert(
                key,
                CachedEntry {
                    value: item,
                    inserted_at: Instant::now(),
                },
            );
        }
    }

    pub fn invalidate_provider(&self, provider_id: &str) {
        let prefix = format!("{provider_id}::");
        if let Ok(mut guard) = self.dir_pages.lock() {
            guard.retain(|k, _| !k.starts_with(&prefix));
        }
        if let Ok(mut guard) = self.item_meta.lock() {
            guard.retain(|k, _| !k.starts_with(&prefix));
        }
    }

    pub fn clear_all(&self) {
        if let Ok(mut guard) = self.dir_pages.lock() {
            guard.clear();
        }
        if let Ok(mut guard) = self.item_meta.lock() {
            guard.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caches_expires_by_ttl_and_invalidates_by_provider() {
        let cache = MetadataCache::new();
        let key = MetadataCache::dir_key("p1", "root", None, 100);
        let page = DirectoryPage {
            items: vec![],
            next_cursor: None,
            total_estimate: Some(0),
        };
        cache.put_dir(key.clone(), page);
        assert!(cache.get_dir(&key, Duration::from_secs(60)).is_some());
        assert!(cache.get_dir(&key, Duration::from_secs(0)).is_none());

        let key2 = MetadataCache::dir_key("p2", "root", None, 100);
        cache.put_dir(
            key.clone(),
            DirectoryPage {
                items: vec![],
                next_cursor: None,
                total_estimate: Some(0),
            },
        );
        cache.put_dir(
            key2.clone(),
            DirectoryPage {
                items: vec![],
                next_cursor: None,
                total_estimate: Some(0),
            },
        );
        cache.invalidate_provider("p1");
        assert!(cache.get_dir(&key, Duration::from_secs(60)).is_none());
        assert!(cache.get_dir(&key2, Duration::from_secs(60)).is_some());

        cache.clear_all();
        assert!(cache.get_dir(&key2, Duration::from_secs(60)).is_none());
    }
}
