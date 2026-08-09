use std::sync::Arc;

use sqlx::SqlitePool;

use crate::config::Config;
use crate::services::broker::InMemoryBroker;

#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub http: reqwest::Client,
    pub config: Arc<Config>,
    pub broker: Arc<InMemoryBroker>,
}
