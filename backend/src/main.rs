mod auth;
mod config;
mod db;
mod error;
mod routes;
mod serde_util;
mod services;
mod state;

use std::sync::Arc;

use tracing_subscriber::EnvFilter;

use crate::config::Config;
use crate::services::broker::InMemoryBroker;
use crate::state::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let config = Arc::new(Config::from_env());

    let pool = db::init_pool(&config.database_path).await?;
    db::bootstrap(&pool).await?;

    let state = AppState {
        pool,
        http: reqwest::Client::new(),
        config: config.clone(),
        broker: Arc::new(InMemoryBroker::new()),
    };

    services::sms_consumer::start(state.clone());
    services::reminder::start(state.clone());
    services::ibkr_keepalive::start(state.clone());

    let app = routes::build_router(state);

    let addr = format!("{}:{}", config.host, config.port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!("Server starting on http://{addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c().await.ok();
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    // SIGTERM has no Windows equivalent — ctrl_c alone covers graceful shutdown there.
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutting down");
}
