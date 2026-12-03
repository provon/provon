use std::collections::HashMap;
use std::sync::Arc;

use iceberg::spec::Schema;
use iceberg::table::Table;
use iceberg_catalog_rest::RestCatalog;
use tokio::sync::{Mutex, RwLock};
use tokio::time::Duration;

use crate::append::AppendBuffer;
use crate::idempotency::SourceCoverage;

#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) catalog: Arc<RestCatalog>,
    pub(crate) service_token: Option<String>,
    pub(crate) cache: Arc<WarehouseCache>,
    pub(crate) append_coalescing: AppendCoalescingConfig,
}

#[derive(Clone, Copy)]
pub struct AppendCoalescingConfig {
    pub window: Duration,
    pub max_rows: usize,
    pub max_bytes: usize,
}

#[derive(Clone, Copy)]
pub struct WarehouseCacheConfig {
    pub max_table_runtimes: usize,
}

pub(crate) struct WarehouseCache {
    pub(crate) namespace_lock: Mutex<()>,
    namespaces: Mutex<BoundedKeyCache>,
    pub(crate) schemas: RwLock<HashMap<&'static str, Schema>>,
    table_runtimes: Mutex<TableRuntimeCache>,
}

pub(crate) struct TableRuntime {
    pub(crate) mutation_lock: Mutex<()>,
    pub(crate) append_buffer: Arc<AppendBuffer>,
    pub(crate) table: RwLock<Option<Arc<Table>>>,
    pub(crate) append_source_coverage: RwLock<Option<SourceCoverage>>,
}

struct TableRuntimeCache {
    entries: HashMap<String, TableRuntimeCacheEntry>,
    max_entries: usize,
    access_clock: u64,
}

struct TableRuntimeCacheEntry {
    runtime: Arc<TableRuntime>,
    last_access: u64,
}

struct BoundedKeyCache {
    entries: HashMap<String, u64>,
    max_entries: usize,
    access_clock: u64,
}

impl WarehouseCache {
    pub(crate) fn new(config: WarehouseCacheConfig) -> Self {
        assert!(
            config.max_table_runtimes > 0,
            "warehouse table runtime cache capacity must be positive"
        );
        Self {
            namespace_lock: Mutex::new(()),
            namespaces: Mutex::new(BoundedKeyCache::new(config.max_table_runtimes)),
            schemas: RwLock::new(HashMap::new()),
            table_runtimes: Mutex::new(TableRuntimeCache::new(config.max_table_runtimes)),
        }
    }

    pub(crate) async fn table_runtime(&self, table_key: &str) -> Arc<TableRuntime> {
        self.table_runtimes.lock().await.get_or_insert(table_key)
    }

    pub(crate) async fn namespace_is_cached(&self, namespace: &str) -> bool {
        self.namespaces.lock().await.contains(namespace)
    }

    pub(crate) async fn remember_namespace(&self, namespace: &str) {
        self.namespaces.lock().await.insert(namespace);
    }

    #[cfg(test)]
    async fn table_runtime_count(&self) -> usize {
        self.table_runtimes.lock().await.entries.len()
    }
}

impl TableRuntime {
    fn new() -> Self {
        Self {
            mutation_lock: Mutex::new(()),
            append_buffer: Arc::new(AppendBuffer::new()),
            table: RwLock::new(None),
            append_source_coverage: RwLock::new(None),
        }
    }
}

impl TableRuntimeCache {
    fn new(max_entries: usize) -> Self {
        Self {
            entries: HashMap::new(),
            max_entries,
            access_clock: 0,
        }
    }

    fn get_or_insert(&mut self, table_key: &str) -> Arc<TableRuntime> {
        let access = self.next_access();
        if let Some(entry) = self.entries.get_mut(table_key) {
            entry.last_access = access;
            let runtime = entry.runtime.clone();
            self.evict_idle_while_over_capacity();
            return runtime;
        }

        self.evict_idle_until_room();
        let runtime = Arc::new(TableRuntime::new());
        self.entries.insert(
            table_key.to_string(),
            TableRuntimeCacheEntry {
                runtime: runtime.clone(),
                last_access: access,
            },
        );
        runtime
    }

    fn evict_idle_until_room(&mut self) {
        while self.entries.len() >= self.max_entries {
            let Some(key) = self.least_recently_used_idle_key() else {
                break;
            };
            self.entries.remove(&key);
        }
    }

    fn evict_idle_while_over_capacity(&mut self) {
        while self.entries.len() > self.max_entries {
            let Some(key) = self.least_recently_used_idle_key() else {
                break;
            };
            self.entries.remove(&key);
        }
    }

    fn least_recently_used_idle_key(&self) -> Option<String> {
        self.entries
            .iter()
            .filter(|(_, entry)| Arc::strong_count(&entry.runtime) == 1)
            .min_by_key(|(_, entry)| entry.last_access)
            .map(|(key, _)| key.clone())
    }

    fn next_access(&mut self) -> u64 {
        self.access_clock = self.access_clock.wrapping_add(1);
        self.access_clock
    }
}

impl BoundedKeyCache {
    fn new(max_entries: usize) -> Self {
        Self {
            entries: HashMap::new(),
            max_entries,
            access_clock: 0,
        }
    }

    fn contains(&mut self, key: &str) -> bool {
        let access = self.next_access();
        let Some(last_access) = self.entries.get_mut(key) else {
            return false;
        };
        *last_access = access;
        true
    }

    fn insert(&mut self, key: &str) {
        let access = self.next_access();
        if !self.entries.contains_key(key) && self.entries.len() >= self.max_entries {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, last_access)| **last_access)
                .map(|(key, _)| key.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(key.to_string(), access);
    }

    fn next_access(&mut self) -> u64 {
        self.access_clock = self.access_clock.wrapping_add(1);
        self.access_clock
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn table_runtime_cache_reuses_entries_for_the_same_table() {
        let cache = WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 2,
        });

        let first = cache.table_runtime("org_1.spans").await;
        let second = cache.table_runtime("org_1.spans").await;

        assert!(Arc::ptr_eq(&first, &second));
    }

    #[tokio::test]
    async fn concurrent_callers_share_one_table_runtime() {
        let cache = Arc::new(WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 2,
        }));
        let runtimes = futures::future::join_all((0..32).map(|_| {
            let cache = cache.clone();
            async move { cache.table_runtime("org_1.spans").await }
        }))
        .await;

        assert!(runtimes
            .iter()
            .all(|runtime| Arc::ptr_eq(&runtimes[0], runtime)));
        assert_eq!(cache.table_runtime_count().await, 1);
    }

    #[tokio::test]
    async fn table_runtime_cache_evicts_the_least_recently_used_idle_entry() {
        let cache = WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 2,
        });
        let first = cache.table_runtime("org_1.spans").await;
        let first_weak = Arc::downgrade(&first);
        drop(first);
        drop(cache.table_runtime("org_2.spans").await);
        drop(cache.table_runtime("org_2.spans").await);

        drop(cache.table_runtime("org_3.spans").await);

        assert!(first_weak.upgrade().is_none());
        assert_eq!(cache.table_runtime_count().await, 2);
    }

    #[tokio::test]
    async fn evicting_a_table_runtime_drops_its_cached_mutation_state_together() {
        let cache = WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 1,
        });
        let first = cache.table_runtime("org_1.spans").await;
        *first.append_source_coverage.write().await = Some(SourceCoverage::default());
        let first_weak = Arc::downgrade(&first);
        drop(first);

        drop(cache.table_runtime("org_2.spans").await);
        let recreated = cache.table_runtime("org_1.spans").await;

        assert!(first_weak.upgrade().is_none());
        assert!(recreated.append_source_coverage.read().await.is_none());
    }

    #[tokio::test]
    async fn active_table_runtimes_are_not_evicted() {
        let cache = WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 1,
        });
        let active = cache.table_runtime("org_1.spans").await;

        drop(cache.table_runtime("org_2.spans").await);

        assert!(Arc::ptr_eq(
            &active,
            &cache.table_runtime("org_1.spans").await
        ));
        assert_eq!(cache.table_runtime_count().await, 1);
    }

    #[tokio::test]
    async fn cache_temporarily_exceeds_capacity_only_for_active_tables() {
        let cache = WarehouseCache::new(WarehouseCacheConfig {
            max_table_runtimes: 1,
        });
        let first = cache.table_runtime("org_1.spans").await;
        let second = cache.table_runtime("org_2.spans").await;
        let first_weak = Arc::downgrade(&first);
        let second_weak = Arc::downgrade(&second);

        assert_eq!(cache.table_runtime_count().await, 2);
        drop(first);
        drop(second);

        drop(cache.table_runtime("org_3.spans").await);

        assert!(first_weak.upgrade().is_none());
        assert!(second_weak.upgrade().is_none());
        assert_eq!(cache.table_runtime_count().await, 1);
    }

    #[test]
    fn namespace_cache_evicts_the_least_recently_used_entry() {
        let mut cache = BoundedKeyCache::new(2);
        cache.insert("org_1");
        cache.insert("org_2");
        assert!(cache.contains("org_1"));

        cache.insert("org_3");

        assert!(cache.contains("org_1"));
        assert!(!cache.contains("org_2"));
        assert!(cache.contains("org_3"));
    }
}
