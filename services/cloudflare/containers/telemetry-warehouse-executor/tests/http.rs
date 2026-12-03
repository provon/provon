use std::collections::HashMap;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use axum::response::Response;
use iceberg::CatalogBuilder;
use iceberg_catalog_rest::{
    RestCatalog, RestCatalogBuilder, REST_CATALOG_PROP_URI, REST_CATALOG_PROP_WAREHOUSE,
};
use provon_telemetry_warehouse_executor::build_app_with_default_coalescing;
use serde_json::{json, Value};
use tower::ServiceExt;

const ORGANIZATION_ID_HEADER: &str = "x-provon-telemetry-warehouse-organization-id";

#[tokio::test]
async fn health_endpoint_is_public_and_returns_ok_json() {
    let response = test_app(Some("secret"))
        .await
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await, json!({ "ok": true }));
}

#[tokio::test]
async fn protected_routes_reject_missing_or_wrong_bearer_token() {
    let request_body = json!({
        "organizationId": "org_1",
        "rows": {}
    });

    let missing_auth = test_app(Some("secret"))
        .await
        .oneshot(json_request("/append", request_body.clone(), None))
        .await
        .unwrap();
    assert_eq!(missing_auth.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        json_body(missing_auth).await,
        json!({ "error": "unauthorized" })
    );

    let wrong_auth = test_app(Some("secret"))
        .await
        .oneshot(json_request(
            "/append",
            request_body,
            Some("Bearer wrong-secret"),
        ))
        .await
        .unwrap();
    assert_eq!(wrong_auth.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        json_body(wrong_auth).await,
        json!({ "error": "unauthorized" })
    );
}

#[tokio::test]
async fn bearer_token_allows_protected_append_requests() {
    let response = test_app(Some("secret"))
        .await
        .oneshot(json_request(
            "/append",
            json!({
                "organizationId": "org_1",
                "rows": {}
            }),
            Some("Bearer secret"),
        ))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await, json!({ "rowsAppended": 0 }));
}

#[tokio::test]
async fn routes_are_open_when_service_token_is_not_configured() {
    let response = test_app(None)
        .await
        .oneshot(json_request(
            "/append",
            json!({
                "organizationId": "org_1",
                "rows": {}
            }),
            None,
        ))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await, json!({ "rowsAppended": 0 }));
}

#[tokio::test]
async fn rejects_a_payload_routed_to_a_different_organization_namespace() {
    let mut request = json_request(
        "/append",
        json!({
            "organizationId": "org_1",
            "rows": {}
        }),
        Some("Bearer secret"),
    );
    request
        .headers_mut()
        .insert(ORGANIZATION_ID_HEADER, "org_2".parse().unwrap());

    let response = test_app(Some("secret"))
        .await
        .oneshot(request)
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(response).await,
        json!({
            "error": "telemetry warehouse routed namespace does not match the mutation payload"
        })
    );
}

#[tokio::test]
async fn rejects_append_without_a_routed_namespace() {
    let request = Request::builder()
        .method("POST")
        .uri("/append")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({
                "organizationId": "org_1",
                "rows": {}
            })
            .to_string(),
        ))
        .unwrap();

    let response = test_app(None).await.oneshot(request).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(response).await,
        json!({ "error": "missing telemetry warehouse routed namespace" })
    );
}

#[tokio::test]
async fn rejects_retention_routed_to_a_different_organization_namespace() {
    let mut request = json_request(
        "/retention/delete",
        json!({
            "table": "org_1.spans",
            "cutoffDate": "2026-01-01",
            "maxFiles": 100
        }),
        None,
    );
    request
        .headers_mut()
        .insert(ORGANIZATION_ID_HEADER, "org_2".parse().unwrap());

    let response = test_app(None).await.oneshot(request).await.unwrap();

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        json_body(response).await,
        json!({
            "error": "telemetry warehouse routed namespace does not match the mutation payload"
        })
    );
}

#[tokio::test]
async fn accepts_concurrent_empty_appends_from_many_organization_namespaces() {
    let app = test_app(None).await;
    let responses = futures::future::join_all((0..128).map(|index| {
        let app = app.clone();
        async move {
            let organization_id = format!("org_{index}");
            app.oneshot(json_request(
                "/append",
                json!({
                    "organizationId": organization_id,
                    "rows": {}
                }),
                None,
            ))
            .await
            .unwrap()
        }
    }))
    .await;

    assert_eq!(responses.len(), 128);
    assert!(responses
        .iter()
        .all(|response| response.status() == StatusCode::OK));
}

async fn test_app(service_token: Option<&str>) -> axum::Router {
    build_app_with_default_coalescing(
        Arc::new(test_catalog().await),
        service_token.map(str::to_string),
    )
}

async fn test_catalog() -> RestCatalog {
    RestCatalogBuilder::default()
        .load(
            "test",
            HashMap::from([
                (
                    REST_CATALOG_PROP_URI.to_string(),
                    "http://127.0.0.1:9".to_string(),
                ),
                (REST_CATALOG_PROP_WAREHOUSE.to_string(), "test".to_string()),
            ]),
        )
        .await
        .unwrap()
}

fn json_request(path: &str, body: Value, authorization: Option<&str>) -> Request<Body> {
    let mut builder = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json");
    if let Some(namespace) = request_namespace(&body) {
        builder = builder.header(ORGANIZATION_ID_HEADER, namespace);
    }
    if let Some(authorization) = authorization {
        builder = builder.header("authorization", authorization);
    }
    builder.body(Body::from(body.to_string())).unwrap()
}

fn request_namespace(body: &Value) -> Option<&str> {
    body.get("organizationId")
        .and_then(Value::as_str)
        .or_else(|| {
            body.get("table")
                .and_then(Value::as_str)
                .and_then(|table| table.trim().split_once('.').map(|(namespace, _)| namespace))
        })
}

async fn json_body(response: Response) -> Value {
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}
