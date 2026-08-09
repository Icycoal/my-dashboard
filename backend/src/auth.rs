use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use chrono::Utc;
use jsonwebtoken::{decode, encode, errors::ErrorKind, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::db::codec::uuid_to_db;
use crate::db::rows::UserRow;
use crate::error::ApiError;
use crate::serde_util::uuid_upper;
use crate::state::AppState;

/// Mirrors Vapor's `UserToken` payload: 30-day expiry, `sub` = user UUID
/// (uppercase, matching Swift's `uuidString`).
#[derive(Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub exp: u64,
}

pub fn sign_token(user_id: &Uuid, secret: &str) -> Result<String, ApiError> {
    let claims = Claims {
        sub: uuid_upper::to_string(user_id),
        exp: (Utc::now().timestamp() as u64) + 60 * 60 * 24 * 30,
    };
    encode(&Header::default(), &claims, &EncodingKey::from_secret(secret.as_bytes()))
        .map_err(|e| ApiError::internal(format!("token signing failed: {e}")))
}

pub async fn load_user(pool: &SqlitePool, id: &Uuid) -> Result<Option<UserRow>, sqlx::Error> {
    sqlx::query_as::<_, UserRow>("SELECT * FROM users WHERE id = ?")
        .bind(uuid_to_db(id))
        .fetch_optional(pool)
        .await
}

/// Extractor equivalent to `UserAuthenticator() + User.guardMiddleware()`:
/// verifies the bearer JWT and loads the user, or rejects with 401.
pub struct CurrentUser(pub UserRow);

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let unauthenticated = || ApiError::unauthorized("User not authenticated.");

        let header = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(unauthenticated)?;
        let token = header.strip_prefix("Bearer ").ok_or_else(unauthenticated)?;

        let mut validation = Validation::default(); // HS256, validates exp
        validation.leeway = 0;
        let claims = decode::<Claims>(
            token,
            &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
            &validation,
        )
        .map_err(|e| match e.kind() {
            ErrorKind::ExpiredSignature => ApiError::unauthorized("expired JWT"),
            ErrorKind::InvalidSignature => {
                ApiError::unauthorized("signature verification failed")
            }
            _ => ApiError::unauthorized("malformed JWT"),
        })?
        .claims;

        let user_id = Uuid::parse_str(&claims.sub).map_err(|_| unauthenticated())?;
        let user = load_user(&state.pool, &user_id)
            .await?
            .ok_or_else(unauthenticated)?;
        Ok(CurrentUser(user))
    }
}
