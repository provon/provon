use std::env;
use std::net::SocketAddr;
use std::sync::Arc;

use anyhow::{Context, Result};
use provon_telemetry_warehouse_executor::{
    build_app_with_config, load_append_coalescing_config, load_rest_catalog,
    load_service_token_for_bind_host, load_warehouse_cache_config,
};
use socket2::{Domain, Socket, Type};
use tokio::signal::unix::{signal, SignalKind};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            env::var("RUST_LOG").unwrap_or_else(|_| "info,provon=info,tower_http=info".to_string()),
        )
        .init();

    let host = env::var("PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_HOST")
        .unwrap_or_else(|_| "0.0.0.0".to_string());
    let service_token = load_service_token_for_bind_host(&host)?;
    let app = build_app_with_config(
        Arc::new(load_rest_catalog().await?),
        service_token,
        load_append_coalescing_config()?,
        load_warehouse_cache_config()?,
    );
    let port = env::var("PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_PORT")
        .unwrap_or_else(|_| "8080".to_string())
        .parse::<u16>()
        .context("invalid PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_PORT")?;
    let addr: SocketAddr = format!("{host}:{port}").parse()?;

    tracing::info!(%addr, "[telemetry-warehouse] executor listening");
    let listener = bind_with_keepalive(addr)?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let mut terminate = signal(SignalKind::terminate()).expect("register SIGTERM handler");
    let mut interrupt = signal(SignalKind::interrupt()).expect("register SIGINT handler");
    tokio::select! {
        _ = terminate.recv() => {
            tracing::info!("[telemetry-warehouse] received SIGTERM, shutting down");
        }
        _ = interrupt.recv() => {
            tracing::info!("[telemetry-warehouse] received SIGINT, shutting down");
        }
    }
}

fn bind_with_keepalive(addr: SocketAddr) -> Result<tokio::net::TcpListener> {
    let socket = Socket::new(Domain::for_address(addr), Type::STREAM, None)
        .context("create listener socket")?;
    socket
        .set_nonblocking(true)
        .context("set listener nonblocking")?;
    // Detect stale TCP peers independently of the Container lifecycle timeout.
    socket.set_keepalive(true).context("enable tcp keepalive")?;
    socket.bind(&addr.into()).context("bind listener socket")?;
    socket.listen(128).context("listen on socket")?;
    let std_listener: std::net::TcpListener = socket.into();
    tokio::net::TcpListener::from_std(std_listener)
        .context("convert std listener to tokio listener")
}
