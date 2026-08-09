use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::db::codec::{dt_to_epoch, now_epoch, uuid_to_db};
use crate::db::rows::{FoodItemRow, FoodLogRow};
use crate::error::{ApiError, ApiResult};
use crate::serde_util::parse_iso8601;
use crate::services::usda;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/food/search", get(search))
        .route("/food/logs", get(list_logs).post(create_log))
        .route("/food/logs/{id}", get(get_log).put(update_log).delete(delete_log))
}

// MARK: DTOs (field-for-field from FoodController.swift)

#[derive(Deserialize)]
struct FoodItemDto {
    name: String,
    #[serde(rename = "usdaFdcId")]
    usda_fdc_id: Option<i64>,
    #[serde(rename = "servingSize")]
    serving_size: Option<f64>,
    #[serde(rename = "servingUnit")]
    serving_unit: Option<String>,
    calories: Option<f64>,
    #[serde(rename = "proteinG")]
    protein_g: Option<f64>,
    #[serde(rename = "carbsG")]
    carbs_g: Option<f64>,
    #[serde(rename = "fatG")]
    fat_g: Option<f64>,
    #[serde(rename = "fiberG")]
    fiber_g: Option<f64>,
    #[serde(rename = "rawDescription")]
    raw_description: Option<String>,
}

#[derive(Deserialize)]
struct CreateLogDto {
    #[serde(rename = "mealType")]
    meal_type: Option<String>,
    #[serde(rename = "loggedAt", default, with = "crate::serde_util::iso8601_opt")]
    logged_at: Option<DateTime<Utc>>,
    notes: Option<String>,
    items: Vec<FoodItemDto>,
}

#[derive(Deserialize)]
struct UpdateLogDto {
    #[serde(rename = "mealType")]
    meal_type: Option<String>,
    #[serde(rename = "loggedAt", default, with = "crate::serde_util::iso8601_opt")]
    logged_at: Option<DateTime<Utc>>,
    notes: Option<String>,
}

#[derive(Serialize)]
struct LogResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    #[serde(rename = "mealType")]
    #[serde(skip_serializing_if = "Option::is_none")]
    meal_type: Option<String>,
    #[serde(rename = "loggedAt", with = "crate::serde_util::iso8601")]
    logged_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notes: Option<String>,
    source: String,
    #[serde(rename = "totalCalories")]
    total_calories: f64,
    items: Vec<ItemResponse>,
}

#[derive(Serialize)]
struct ItemResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    name: String,
    #[serde(rename = "usdaFdcId")]
    #[serde(skip_serializing_if = "Option::is_none")]
    usda_fdc_id: Option<i64>,
    #[serde(rename = "servingSize")]
    #[serde(skip_serializing_if = "Option::is_none")]
    serving_size: Option<f64>,
    #[serde(rename = "servingUnit")]
    #[serde(skip_serializing_if = "Option::is_none")]
    serving_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    calories: Option<f64>,
    #[serde(rename = "proteinG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    protein_g: Option<f64>,
    #[serde(rename = "carbsG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    carbs_g: Option<f64>,
    #[serde(rename = "fatG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    fat_g: Option<f64>,
    #[serde(rename = "fiberG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    fiber_g: Option<f64>,
}

async fn to_response(pool: &SqlitePool, log: FoodLogRow) -> Result<LogResponse, sqlx::Error> {
    let items = sqlx::query_as::<_, FoodItemRow>("SELECT * FROM food_items WHERE food_log_id = ?")
        .bind(uuid_to_db(&log.id))
        .fetch_all(pool)
        .await?;
    let items: Vec<ItemResponse> = items
        .into_iter()
        .map(|i| ItemResponse {
            id: i.id,
            name: i.name,
            usda_fdc_id: i.usda_fdc_id,
            serving_size: i.serving_size,
            serving_unit: i.serving_unit,
            calories: i.calories,
            protein_g: i.protein_g,
            carbs_g: i.carbs_g,
            fat_g: i.fat_g,
            fiber_g: i.fiber_g,
        })
        .collect();
    let total_calories = items.iter().filter_map(|i| i.calories).sum();
    Ok(LogResponse {
        id: log.id,
        meal_type: log.meal_type,
        logged_at: log.logged_at,
        notes: log.notes,
        source: log.source,
        total_calories,
        items,
    })
}

async fn resolve(pool: &SqlitePool, user_id: &Uuid, id: &str) -> ApiResult<FoodLogRow> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::bad_request("Invalid log id"))?;
    sqlx::query_as::<_, FoodLogRow>("SELECT * FROM food_logs WHERE id = ? AND user_id = ?")
        .bind(uuid_to_db(&id))
        .bind(uuid_to_db(user_id))
        .fetch_optional(pool)
        .await?
        .ok_or_else(ApiError::not_found)
}

// MARK: Search (USDA proxy)

#[derive(Deserialize)]
struct SearchQuery {
    query: Option<String>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
}

async fn search(
    State(state): State<AppState>,
    CurrentUser(_user): CurrentUser,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<Vec<usda::FoodSummary>>> {
    let query = q
        .query
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::bad_request("Missing 'query' parameter"))?;
    let page_size = q.page_size.unwrap_or(10);
    let result = usda::search(&state, &query, page_size).await?;
    Ok(Json(result.foods.into_iter().map(usda::summarize).collect()))
}

// MARK: Logs

#[derive(Deserialize)]
struct ListQuery {
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

async fn list_logs(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<LogResponse>>> {
    let from = q.from.as_deref().and_then(parse_iso8601);
    let to = q.to.as_deref().and_then(parse_iso8601);
    let limit = q.limit.unwrap_or(100);

    let mut sql = String::from("SELECT * FROM food_logs WHERE user_id = ?");
    if from.is_some() {
        sql.push_str(" AND logged_at >= ?");
    }
    if to.is_some() {
        sql.push_str(" AND logged_at <= ?");
    }
    sql.push_str(" ORDER BY logged_at DESC LIMIT ?");

    let mut query = sqlx::query_as::<_, FoodLogRow>(&sql).bind(uuid_to_db(&user.id));
    if let Some(from) = from {
        query = query.bind(dt_to_epoch(&from));
    }
    if let Some(to) = to {
        query = query.bind(dt_to_epoch(&to));
    }
    let logs = query.bind(limit).fetch_all(&state.pool).await?;

    let mut out = Vec::with_capacity(logs.len());
    for log in logs {
        out.push(to_response(&state.pool, log).await?);
    }
    Ok(Json(out))
}

async fn get_log(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<LogResponse>> {
    let log = resolve(&state.pool, &user.id, &id).await?;
    Ok(Json(to_response(&state.pool, log).await?))
}

async fn create_log(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(dto): Json<CreateLogDto>,
) -> ApiResult<Json<LogResponse>> {
    let log_id = Uuid::new_v4();
    let logged_at = dto.logged_at.unwrap_or_else(Utc::now);
    let now = now_epoch();

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO food_logs (id, user_id, meal_type, logged_at, notes, source, created_at) \
         VALUES (?, ?, ?, ?, ?, 'app', ?)",
    )
    .bind(uuid_to_db(&log_id))
    .bind(uuid_to_db(&user.id))
    .bind(&dto.meal_type)
    .bind(dt_to_epoch(&logged_at))
    .bind(&dto.notes)
    .bind(now)
    .execute(&mut *tx)
    .await?;

    for item in &dto.items {
        sqlx::query(
            "INSERT INTO food_items (id, food_log_id, name, usda_fdc_id, serving_size, \
             serving_unit, calories, protein_g, carbs_g, fat_g, fiber_g, raw_description, \
             created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid_to_db(&Uuid::new_v4()))
        .bind(uuid_to_db(&log_id))
        .bind(&item.name)
        .bind(item.usda_fdc_id)
        .bind(item.serving_size)
        .bind(&item.serving_unit)
        .bind(item.calories)
        .bind(item.protein_g)
        .bind(item.carbs_g)
        .bind(item.fat_g)
        .bind(item.fiber_g)
        .bind(&item.raw_description)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let log = sqlx::query_as::<_, FoodLogRow>("SELECT * FROM food_logs WHERE id = ?")
        .bind(uuid_to_db(&log_id))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(to_response(&state.pool, log).await?))
}

async fn update_log(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
    Json(dto): Json<UpdateLogDto>,
) -> ApiResult<Json<LogResponse>> {
    let log = resolve(&state.pool, &user.id, &id).await?;

    let mut sql = String::from("UPDATE food_logs SET id = id");
    if dto.meal_type.is_some() {
        sql.push_str(", meal_type = ?");
    }
    if dto.logged_at.is_some() {
        sql.push_str(", logged_at = ?");
    }
    if dto.notes.is_some() {
        sql.push_str(", notes = ?");
    }
    sql.push_str(" WHERE id = ?");

    let mut query = sqlx::query(&sql);
    if let Some(m) = &dto.meal_type {
        query = query.bind(m);
    }
    if let Some(l) = &dto.logged_at {
        query = query.bind(dt_to_epoch(l));
    }
    if let Some(n) = &dto.notes {
        query = query.bind(n);
    }
    query.bind(uuid_to_db(&log.id)).execute(&state.pool).await?;

    let log = sqlx::query_as::<_, FoodLogRow>("SELECT * FROM food_logs WHERE id = ?")
        .bind(uuid_to_db(&log.id))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(to_response(&state.pool, log).await?))
}

async fn delete_log(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let log = resolve(&state.pool, &user.id, &id).await?;
    sqlx::query("DELETE FROM food_logs WHERE id = ?")
        .bind(uuid_to_db(&log.id))
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
