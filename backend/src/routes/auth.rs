use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::auth::sign_token;
use crate::db::codec::{now_epoch, uuid_to_db};
use crate::db::rows::UserRow;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/password", post(password_login))
}

#[derive(Deserialize)]
struct RegisterDto {
    name: String,
    email: String,
    password: String,
    #[serde(rename = "phoneNumber")]
    phone_number: Option<String>,
    timezone: Option<String>,
}

#[derive(Deserialize)]
struct LoginDto {
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct PasswordDto {
    password: String,
}

#[derive(Serialize)]
struct TokenResponse {
    token: String,
    #[serde(rename = "userId", with = "crate::serde_util::uuid_upper")]
    user_id: Uuid,
    name: String,
    email: String,
}

fn token_response(user_id: &Uuid, name: &str, email: &str, secret: &str) -> ApiResult<Json<TokenResponse>> {
    Ok(Json(TokenResponse {
        token: sign_token(user_id, secret)?,
        user_id: *user_id,
        name: name.to_string(),
        email: email.to_string(),
    }))
}

fn hash_password(password: &str) -> ApiResult<String> {
    // Cost 12, matching Vapor's Bcrypt default.
    bcrypt::hash(password, 12).map_err(|e| ApiError::internal(format!("hash failed: {e}")))
}

fn verify_password(password: &str, hash: &str) -> ApiResult<bool> {
    // The bcrypt crate accepts $2a$/$2b$/$2x$/$2y$ — existing hashes are $2y$.
    bcrypt::verify(password, hash).map_err(|e| ApiError::internal(format!("verify failed: {e}")))
}

async fn insert_user(
    pool: &SqlitePool,
    name: &str,
    email: &str,
    password_hash: &str,
    phone_number: Option<&str>,
    timezone: &str,
) -> ApiResult<Uuid> {
    let id = Uuid::new_v4();
    let now = now_epoch();
    sqlx::query(
        "INSERT INTO users (id, name, phone_number, email, password_hash, timezone, \
         sms_reminders_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .bind(uuid_to_db(&id))
    .bind(name)
    .bind(phone_number)
    .bind(email)
    .bind(password_hash)
    .bind(timezone)
    .bind(now)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(id)
}

async fn register(
    State(state): State<AppState>,
    Json(dto): Json<RegisterDto>,
) -> ApiResult<Json<TokenResponse>> {
    if !state.config.allow_register {
        return Err(ApiError::forbidden(
            "Registration is disabled. Set ALLOW_REGISTER=true to enable bootstrap.",
        ));
    }
    let email = dto.email.to_lowercase();
    let hash = hash_password(&dto.password)?;
    let timezone = dto.timezone.as_deref().unwrap_or("America/New_York");
    let id = insert_user(&state.pool, &dto.name, &email, &hash, dto.phone_number.as_deref(), timezone).await?;
    token_response(&id, &dto.name, &email, &state.config.jwt_secret)
}

async fn login(
    State(state): State<AppState>,
    Json(dto): Json<LoginDto>,
) -> ApiResult<Json<TokenResponse>> {
    let user = sqlx::query_as::<_, UserRow>("SELECT * FROM users WHERE email = ?")
        .bind(dto.email.to_lowercase())
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::unauthorized("Invalid credentials"))?;
    if !verify_password(&dto.password, &user.password_hash)? {
        return Err(ApiError::unauthorized("Invalid credentials"));
    }
    token_response(&user.id, &user.name, &user.email, &state.config.jwt_secret)
}

/// Single-user password-only login; first call bootstraps the account when
/// ALLOW_REGISTER=true.
async fn password_login(
    State(state): State<AppState>,
    Json(dto): Json<PasswordDto>,
) -> ApiResult<Json<TokenResponse>> {
    let existing = sqlx::query_as::<_, UserRow>("SELECT * FROM users LIMIT 1")
        .fetch_optional(&state.pool)
        .await?;
    if let Some(user) = existing {
        if !verify_password(&dto.password, &user.password_hash)? {
            return Err(ApiError::unauthorized("Invalid password"));
        }
        return token_response(&user.id, &user.name, &user.email, &state.config.jwt_secret);
    }
    if !state.config.allow_register {
        return Err(ApiError::new(
            axum::http::StatusCode::NOT_FOUND,
            "No account exists. Set ALLOW_REGISTER=true and POST again to bootstrap.",
        ));
    }
    let hash = hash_password(&dto.password)?;
    let id = insert_user(&state.pool, "Owner", "owner@local", &hash, None, "America/New_York").await?;
    token_response(&id, "Owner", "owner@local", &state.config.jwt_secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_vapor_style_2y_bcrypt_hashes() {
        // Vapor's Bcrypt writes $2y$ hashes; the existing DB rows must keep
        // verifying after the migration. Fixture generated with htpasswd.
        let hash = "$2y$12$/daxtUK1rrILyZt1DpDV4e0ES5OicyO5Y7Tpc06zouYqXzGYz.Sry";
        assert!(verify_password("correct horse battery staple", hash).unwrap());
        assert!(!verify_password("wrong password", hash).unwrap());
    }

    #[test]
    fn new_hashes_verify_and_use_cost_12() {
        let hash = hash_password("hunter2").unwrap();
        assert!(hash.starts_with("$2b$12$") || hash.starts_with("$2y$12$"), "{hash}");
        assert!(verify_password("hunter2", &hash).unwrap());
    }
}
