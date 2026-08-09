use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::db::codec::{dt_to_epoch, now_epoch, uuid_to_db};
use crate::db::rows::WeightEntryRow;
use crate::error::{ApiError, ApiResult};
use crate::serde_util::parse_iso8601;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/weight", get(list).post(create))
        .route("/weight/{id}", axum::routing::delete(delete))
        .route("/weight/trend", get(trend))
}

/// Full-model shape Fluent serialized for `WeightEntry` (nested user ref).
#[derive(Serialize)]
struct WeightEntryResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    user: UserRef,
    #[serde(rename = "weightLbs")]
    weight_lbs: f64,
    #[serde(rename = "loggedAt", with = "crate::serde_util::iso8601")]
    logged_at: DateTime<Utc>,
    source: String,
    #[serde(rename = "createdAt", with = "crate::serde_util::iso8601_opt")]
    #[serde(skip_serializing_if = "Option::is_none")]
    created_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct UserRef {
    #[serde(with = "crate::serde_util::uuid_upper")]
    pub id: Uuid,
}

impl WeightEntryResponse {
    fn from_row(row: WeightEntryRow) -> Self {
        Self {
            id: row.id,
            user: UserRef { id: row.user_id },
            weight_lbs: row.weight_lbs,
            logged_at: row.logged_at,
            source: row.source,
            created_at: row.created_at,
        }
    }
}

#[derive(Deserialize)]
struct ListQuery {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<WeightEntryResponse>>> {
    // Like Vapor's `try? req.query.get(Date.self)`: unparseable dates are ignored.
    let from = q.from.as_deref().and_then(parse_iso8601);
    let to = q.to.as_deref().and_then(parse_iso8601);
    let limit = q.limit.unwrap_or(100);

    let mut sql = String::from("SELECT * FROM weight_entries WHERE user_id = ?");
    if from.is_some() {
        sql.push_str(" AND logged_at >= ?");
    }
    if to.is_some() {
        sql.push_str(" AND logged_at <= ?");
    }
    sql.push_str(" ORDER BY logged_at DESC LIMIT ?");

    let mut query = sqlx::query_as::<_, WeightEntryRow>(&sql).bind(uuid_to_db(&user.id));
    if let Some(from) = from {
        query = query.bind(dt_to_epoch(&from));
    }
    if let Some(to) = to {
        query = query.bind(dt_to_epoch(&to));
    }
    let rows = query.bind(limit).fetch_all(&state.pool).await?;
    Ok(Json(rows.into_iter().map(WeightEntryResponse::from_row).collect()))
}

#[derive(Deserialize)]
struct CreateDto {
    #[serde(rename = "weightLbs")]
    weight_lbs: f64,
    #[serde(rename = "loggedAt", default, with = "crate::serde_util::iso8601_opt")]
    logged_at: Option<DateTime<Utc>>,
}

async fn create(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(dto): Json<CreateDto>,
) -> ApiResult<Json<WeightEntryResponse>> {
    let id = Uuid::new_v4();
    let logged_at = dto.logged_at.unwrap_or_else(Utc::now);
    sqlx::query(
        "INSERT INTO weight_entries (id, user_id, weight_lbs, logged_at, source, created_at) \
         VALUES (?, ?, ?, ?, 'app', ?)",
    )
    .bind(uuid_to_db(&id))
    .bind(uuid_to_db(&user.id))
    .bind(dto.weight_lbs)
    .bind(dt_to_epoch(&logged_at))
    .bind(now_epoch())
    .execute(&state.pool)
    .await?;

    let row = sqlx::query_as::<_, WeightEntryRow>("SELECT * FROM weight_entries WHERE id = ?")
        .bind(uuid_to_db(&id))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(WeightEntryResponse::from_row(row)))
}

async fn delete(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let result = sqlx::query("DELETE FROM weight_entries WHERE id = ? AND user_id = ?")
        .bind(uuid_to_db(&id))
        .bind(uuid_to_db(&user.id))
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct TrendQuery {
    days: Option<i64>,
}

#[derive(Serialize)]
struct TrendPoint {
    #[serde(with = "crate::serde_util::iso8601")]
    date: DateTime<Utc>,
    #[serde(rename = "weightLbs")]
    weight_lbs: f64,
}

async fn trend(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Query(q): Query<TrendQuery>,
) -> ApiResult<Json<Vec<TrendPoint>>> {
    let days = q.days.unwrap_or(30);
    let since = Utc::now() - Duration::days(days);
    let rows = sqlx::query_as::<_, WeightEntryRow>(
        "SELECT * FROM weight_entries WHERE user_id = ? AND logged_at >= ? \
         ORDER BY logged_at ASC",
    )
    .bind(uuid_to_db(&user.id))
    .bind(dt_to_epoch(&since))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(|r| TrendPoint { date: r.logged_at, weight_lbs: r.weight_lbs })
            .collect(),
    ))
}
