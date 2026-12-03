mod append;
mod idempotency;
mod manifests;
mod retention;
mod state;
mod storage;
mod time;
mod types;
mod values;

use std::collections::HashMap;
use std::env;
use std::sync::Arc;

use anyhow::{anyhow, Context, Result};
use append::execute_append;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use iceberg::CatalogBuilder;
use iceberg_catalog_rest::{
    RestCatalog, RestCatalogBuilder, REST_CATALOG_PROP_URI, REST_CATALOG_PROP_WAREHOUSE,
};
use iceberg_storage_opendal::OpenDalStorageFactory;
use retention::execute_retention_delete;
use serde_json::Value;
use state::{AppState, WarehouseCache};
use tokio::time::Duration;
use tower_http::trace::TraceLayer;
use types::{AppendRequest, AppendResponse, RetentionDeleteRequest, RetentionDeleteResponse};

pub use state::{AppendCoalescingConfig, WarehouseCacheConfig};

// Appends are coalesced only long enough to group bursty ingest; file-count
// maintenance is handled by Basin Catalog compaction. Keeping the window and
// byte cap small bounds per-request latency and the 256 MiB lite container's
// memory while still avoiding one Parquet file per trace.
const DEFAULT_APPEND_COALESCE_WINDOW_MS: u64 = 250;
const DEFAULT_APPEND_COALESCE_MAX_ROWS: usize = 4_000;
const DEFAULT_APPEND_COALESCE_MAX_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_CACHE_MAX_TABLES: usize = 256;
const EXECUTOR_TOKEN_ENV: &str = "PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN";
const ORGANIZATION_ID_HEADER: &str = "x-provon-telemetry-warehouse-organization-id";

pub fn build_app(
    catalog: Arc<RestCatalog>,
    service_token: Option<String>,
    append_coalescing: AppendCoalescingConfig,
) -> Router {
    build_app_with_config(
        catalog,
        service_token,
        append_coalescing,
        default_warehouse_cache_config(),
    )
}

pub fn build_app_with_config(
    catalog: Arc<RestCatalog>,
    service_token: Option<String>,
    append_coalescing: AppendCoalescingConfig,
    cache_config: WarehouseCacheConfig,
) -> Router {
    let state = AppState {
        catalog,
        service_token,
        cache: Arc::new(WarehouseCache::new(cache_config)),
        append_coalescing,
    };

    Router::new()
        .route("/health", get(handle_health))
        .route("/append", post(handle_append))
        .route("/retention/delete", post(handle_retention_delete))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

pub fn build_app_with_default_coalescing(
    catalog: Arc<RestCatalog>,
    service_token: Option<String>,
) -> Router {
    build_app(catalog, service_token, default_append_coalescing_config())
}

pub fn default_append_coalescing_config() -> AppendCoalescingConfig {
    AppendCoalescingConfig {
        window: Duration::from_millis(DEFAULT_APPEND_COALESCE_WINDOW_MS),
        max_rows: DEFAULT_APPEND_COALESCE_MAX_ROWS,
        max_bytes: DEFAULT_APPEND_COALESCE_MAX_BYTES,
    }
}

pub fn default_warehouse_cache_config() -> WarehouseCacheConfig {
    WarehouseCacheConfig {
        max_table_runtimes: DEFAULT_CACHE_MAX_TABLES,
    }
}

pub fn load_service_token_for_bind_host(host: &str) -> Result<Option<String>> {
    service_token_for_bind_host(host, optional_env(EXECUTOR_TOKEN_ENV))
}

pub fn service_token_for_bind_host(host: &str, token: Option<String>) -> Result<Option<String>> {
    if token.is_some() {
        return Ok(token);
    }
    if is_loopback_bind_host(host) {
        return Ok(None);
    }
    Err(anyhow!(
        "missing required env: {EXECUTOR_TOKEN_ENV} (required when telemetry warehouse executor binds non-loopback host {host}; bind to 127.0.0.1 or localhost for unauthenticated local development)"
    ))
}

pub async fn load_rest_catalog() -> Result<RestCatalog> {
    let uri = required_env("PROVON_BASIN_CATALOG_URI")?;
    let warehouse = required_env("PROVON_BASIN_CATALOG_WAREHOUSE")?;
    let token = required_env("PROVON_BASIN_CATALOG_TOKEN")?;
    let mut props = HashMap::from([
        (REST_CATALOG_PROP_URI.to_string(), uri),
        (REST_CATALOG_PROP_WAREHOUSE.to_string(), warehouse),
        ("token".to_string(), token),
    ]);
    insert_optional_prop(
        &mut props,
        "s3.region",
        optional_env("PROVON_R2_OBJECT_REGION"),
    );
    insert_optional_prop(
        &mut props,
        "s3.endpoint",
        optional_env("PROVON_R2_OBJECT_ENDPOINT"),
    );
    insert_optional_prop(
        &mut props,
        "s3.access-key-id",
        optional_env("PROVON_R2_OBJECT_ACCESS_KEY_ID"),
    );
    insert_optional_prop(
        &mut props,
        "s3.secret-access-key",
        optional_env("PROVON_R2_OBJECT_SECRET_ACCESS_KEY"),
    );
    insert_optional_prop(
        &mut props,
        "s3.session-token",
        optional_env("PROVON_R2_OBJECT_SESSION_TOKEN"),
    );
    RestCatalogBuilder::default()
        .with_storage_factory(Arc::new(OpenDalStorageFactory::S3 {
            customized_credential_load: None,
        }))
        .load("provon-basin-catalog", props)
        .await
        .map_err(Into::into)
}

pub fn load_append_coalescing_config() -> Result<AppendCoalescingConfig> {
    let window_ms = optional_env("PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS")
        .map(|value| {
            value
                .parse::<u64>()
                .context("invalid PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS")
        })
        .transpose()?
        .unwrap_or(DEFAULT_APPEND_COALESCE_WINDOW_MS);
    Ok(AppendCoalescingConfig {
        window: Duration::from_millis(window_ms),
        max_rows: optional_usize_env("PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_ROWS")?
            .unwrap_or(DEFAULT_APPEND_COALESCE_MAX_ROWS),
        max_bytes: optional_usize_env("PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MAX_BYTES")?
            .unwrap_or(DEFAULT_APPEND_COALESCE_MAX_BYTES),
    })
}

pub fn load_warehouse_cache_config() -> Result<WarehouseCacheConfig> {
    warehouse_cache_config(optional_usize_env(
        "PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES",
    )?)
}

fn warehouse_cache_config(max_table_runtimes: Option<usize>) -> Result<WarehouseCacheConfig> {
    let max_table_runtimes = max_table_runtimes.unwrap_or(DEFAULT_CACHE_MAX_TABLES);
    if max_table_runtimes == 0 {
        return Err(anyhow!(
            "PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES must be greater than zero"
        ));
    }
    Ok(WarehouseCacheConfig { max_table_runtimes })
}

fn optional_usize_env(name: &str) -> Result<Option<usize>> {
    optional_env(name)
        .map(|value| {
            value
                .parse::<usize>()
                .with_context(|| format!("invalid {name}"))
        })
        .transpose()
}

async fn handle_health() -> Json<Value> {
    tracing::info!("[telemetry-warehouse] request start: GET /health");
    let response = Json(serde_json::json!({ "ok": true }));
    tracing::info!("[telemetry-warehouse] request complete: GET /health");
    response
}

async fn handle_append(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<AppendRequest>,
) -> Result<Json<AppendResponse>, (StatusCode, Json<Value>)> {
    let organization_id = request.organization_id.clone();
    tracing::info!(%organization_id, "[telemetry-warehouse] request start: POST /append");
    authorize(&state, &headers)?;
    validate_routed_namespace(&headers, &organization_id)?;
    let result = execute_append(&state, request)
        .await
        .map(|rows_appended| Json(AppendResponse { rows_appended }))
        .map_err(internal_error);
    match &result {
        Ok(response) => tracing::info!(
            %organization_id,
            rows_appended = response.rows_appended,
            "[telemetry-warehouse] request complete: POST /append"
        ),
        Err((status, _)) => tracing::info!(
            %organization_id,
            %status,
            "[telemetry-warehouse] request complete: POST /append"
        ),
    }
    result
}

async fn handle_retention_delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<RetentionDeleteRequest>,
) -> Result<Json<RetentionDeleteResponse>, (StatusCode, Json<Value>)> {
    let table = request.table.clone();
    tracing::info!(%table, "[telemetry-warehouse] request start: POST /retention/delete");
    authorize(&state, &headers)?;
    let Some((namespace, _)) = table.trim().split_once('.') else {
        return Err(bad_request(
            "telemetry warehouse mutation table must be namespace-qualified",
        ));
    };
    validate_routed_namespace(&headers, namespace)?;
    let result = execute_retention_delete(&state, request)
        .await
        .map(Json)
        .map_err(internal_error);
    match &result {
        Ok(response) => tracing::info!(
            %table,
            rows_affected = response.rows_affected,
            "[telemetry-warehouse] request complete: POST /retention/delete"
        ),
        Err((status, _)) => tracing::info!(
            %table,
            %status,
            "[telemetry-warehouse] request complete: POST /retention/delete"
        ),
    }
    result
}

fn authorize(state: &AppState, headers: &HeaderMap) -> Result<(), (StatusCode, Json<Value>)> {
    let Some(token) = &state.service_token else {
        return Ok(());
    };
    let expected = format!("Bearer {token}");
    if headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        == Some(&expected)
    {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "unauthorized" })),
        ))
    }
}

fn validate_routed_namespace(
    headers: &HeaderMap,
    expected_namespace: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    let routed_namespace = headers
        .get(ORGANIZATION_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| bad_request("missing telemetry warehouse routed namespace"))?;
    if routed_namespace != expected_namespace.trim() {
        return Err(bad_request(
            "telemetry warehouse routed namespace does not match the mutation payload",
        ));
    }
    Ok(())
}

fn bad_request(message: &str) -> (StatusCode, Json<Value>) {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": message })),
    )
}

fn internal_error(error: anyhow::Error) -> (StatusCode, Json<Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": error.to_string() })),
    )
}

fn required_env(name: &str) -> Result<String> {
    optional_env(name).ok_or_else(|| anyhow!("missing required env: {name}"))
}

fn is_loopback_bind_host(host: &str) -> bool {
    matches!(host.trim(), "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

pub fn optional_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn insert_optional_prop(props: &mut HashMap<String, String>, key: &str, value: Option<String>) {
    if let Some(value) = value {
        props.insert(key.to_string(), value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_loopback_bind_host_requires_service_token() {
        let err = service_token_for_bind_host("0.0.0.0", None).unwrap_err();

        assert!(err
            .to_string()
            .contains("missing required env: PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN"));
    }

    #[test]
    fn loopback_bind_host_allows_missing_service_token_for_local_development() {
        assert_eq!(
            service_token_for_bind_host("127.0.0.1", None).unwrap(),
            None
        );
        assert_eq!(
            service_token_for_bind_host("localhost", None).unwrap(),
            None
        );
        assert_eq!(service_token_for_bind_host("::1", None).unwrap(), None);
    }

    #[test]
    fn configured_service_token_is_used_for_any_bind_host() {
        assert_eq!(
            service_token_for_bind_host("0.0.0.0", Some("secret".to_string())).unwrap(),
            Some("secret".to_string())
        );
    }

    #[test]
    fn warehouse_cache_capacity_must_be_positive() {
        assert_eq!(
            warehouse_cache_config(None).unwrap().max_table_runtimes,
            DEFAULT_CACHE_MAX_TABLES
        );
        assert_eq!(
            warehouse_cache_config(Some(64)).unwrap().max_table_runtimes,
            64
        );
        assert!(warehouse_cache_config(Some(0)).is_err());
    }
}
