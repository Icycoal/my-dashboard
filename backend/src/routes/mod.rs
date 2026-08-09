pub mod auth;
pub mod dashboard;
pub mod finance;
pub mod food;
pub mod ibkr;
pub mod plaid;
pub mod quotes;
pub mod twilio;
pub mod weight;
pub mod workouts;

use axum::extract::DefaultBodyLimit;
use axum::http::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, ORIGIN};
use axum::http::{HeaderValue, Method};
use axum::routing::get;
use axum::Router;
use tower_http::cors::CorsLayer;

use crate::error::ApiError;
use crate::state::AppState;

pub fn build_router(state: AppState) -> Router {
    // Mirrors configure.swift's CORSMiddleware: single allowed origin,
    // same method/header lists.
    let cors = CorsLayer::new()
        .allow_origin("http://localhost:3000".parse::<HeaderValue>().unwrap())
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
            Method::PATCH,
        ])
        .allow_headers([ACCEPT, AUTHORIZATION, CONTENT_TYPE, ORIGIN])
        .max_age(std::time::Duration::from_secs(600));

    let v1 = Router::new()
        .merge(auth::router())
        .merge(twilio::router())
        .merge(weight::router())
        .merge(workouts::router())
        .merge(food::router())
        .merge(dashboard::router())
        .merge(finance::router())
        .merge(plaid::router())
        .merge(ibkr::router())
        .merge(quotes::router());

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .nest("/api/v1", v1)
        // Vapor answers both unknown routes and wrong-method requests with
        // 404 {"error":true,"reason":"Not Found"}.
        .fallback(|| async { ApiError::not_found() })
        .method_not_allowed_fallback(|| async { ApiError::not_found() })
        .layer(cors)
        .layer(DefaultBodyLimit::max(10 * 1024 * 1024))
        .with_state(state)
}
