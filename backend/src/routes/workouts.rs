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
use crate::db::rows::{ExerciseRow, ExerciseSetRow, WorkoutRow};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/workouts", get(list).post(create))
        .route("/workouts/{id}", get(detail).put(update).delete(delete))
}

// MARK: DTOs (field-for-field from WorkoutController.swift)

#[derive(Deserialize)]
struct SetDto {
    #[serde(rename = "setNumber")]
    set_number: Option<i64>,
    reps: Option<i64>,
    #[serde(rename = "weightLbs")]
    weight_lbs: Option<f64>,
    #[serde(rename = "durationSeconds")]
    duration_seconds: Option<i64>,
    #[serde(rename = "distanceMiles")]
    distance_miles: Option<f64>,
}

#[derive(Deserialize)]
struct ExerciseDto {
    name: String,
    #[serde(rename = "exerciseType")]
    exercise_type: String, // strength | cardio | flexibility
    #[serde(rename = "sortOrder")]
    sort_order: Option<i64>,
    sets: Option<Vec<SetDto>>,
}

#[derive(Deserialize)]
struct CreateDto {
    name: Option<String>,
    #[serde(rename = "startedAt", default, with = "crate::serde_util::iso8601_opt")]
    started_at: Option<DateTime<Utc>>,
    #[serde(rename = "endedAt", default, with = "crate::serde_util::iso8601_opt")]
    ended_at: Option<DateTime<Utc>>,
    #[serde(rename = "durationMinutes")]
    duration_minutes: Option<i64>,
    notes: Option<String>,
    exercises: Option<Vec<ExerciseDto>>,
}

#[derive(Deserialize)]
struct UpdateDto {
    name: Option<String>,
    #[serde(rename = "endedAt", default, with = "crate::serde_util::iso8601_opt")]
    ended_at: Option<DateTime<Utc>>,
    #[serde(rename = "durationMinutes")]
    duration_minutes: Option<i64>,
    notes: Option<String>,
}

#[derive(Serialize)]
struct WorkoutResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(rename = "startedAt", with = "crate::serde_util::iso8601")]
    started_at: DateTime<Utc>,
    #[serde(rename = "endedAt", with = "crate::serde_util::iso8601_opt")]
    #[serde(skip_serializing_if = "Option::is_none")]
    ended_at: Option<DateTime<Utc>>,
    #[serde(rename = "durationMinutes")]
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_minutes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    notes: Option<String>,
    source: String,
    exercises: Vec<ExerciseResponse>,
}

#[derive(Serialize)]
struct ExerciseResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    name: String,
    #[serde(rename = "exerciseType")]
    exercise_type: String,
    #[serde(rename = "sortOrder")]
    sort_order: i64,
    sets: Vec<SetResponse>,
}

#[derive(Serialize)]
struct SetResponse {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    #[serde(rename = "setNumber")]
    set_number: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    reps: Option<i64>,
    #[serde(rename = "weightLbs")]
    #[serde(skip_serializing_if = "Option::is_none")]
    weight_lbs: Option<f64>,
    #[serde(rename = "durationSeconds")]
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_seconds: Option<i64>,
    #[serde(rename = "distanceMiles")]
    #[serde(skip_serializing_if = "Option::is_none")]
    distance_miles: Option<f64>,
}

/// Load exercises+sets for a workout and assemble the response, sorted by
/// sortOrder / setNumber like Swift's `toResponse`.
async fn to_response(pool: &SqlitePool, w: WorkoutRow) -> Result<WorkoutResponse, sqlx::Error> {
    let exercises = sqlx::query_as::<_, ExerciseRow>(
        "SELECT * FROM exercises WHERE workout_id = ? ORDER BY sort_order ASC",
    )
    .bind(uuid_to_db(&w.id))
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(exercises.len());
    for ex in exercises {
        let sets = sqlx::query_as::<_, ExerciseSetRow>(
            "SELECT * FROM exercise_sets WHERE exercise_id = ? ORDER BY set_number ASC",
        )
        .bind(uuid_to_db(&ex.id))
        .fetch_all(pool)
        .await?;
        out.push(ExerciseResponse {
            id: ex.id,
            name: ex.name,
            exercise_type: ex.exercise_type,
            sort_order: ex.sort_order,
            sets: sets
                .into_iter()
                .map(|s| SetResponse {
                    id: s.id,
                    set_number: s.set_number,
                    reps: s.reps,
                    weight_lbs: s.weight_lbs,
                    duration_seconds: s.duration_seconds,
                    distance_miles: s.distance_miles,
                })
                .collect(),
        });
    }

    Ok(WorkoutResponse {
        id: w.id,
        name: w.name,
        started_at: w.started_at,
        ended_at: w.ended_at,
        duration_minutes: w.duration_minutes,
        notes: w.notes,
        source: w.source,
        exercises: out,
    })
}

async fn resolve_workout(
    pool: &SqlitePool,
    user_id: &Uuid,
    id: &str,
) -> ApiResult<WorkoutRow> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::bad_request("Invalid workout id"))?;
    sqlx::query_as::<_, WorkoutRow>("SELECT * FROM workouts WHERE id = ? AND user_id = ?")
        .bind(uuid_to_db(&id))
        .bind(uuid_to_db(user_id))
        .fetch_optional(pool)
        .await?
        .ok_or_else(ApiError::not_found)
}

#[derive(Deserialize)]
struct ListQuery {
    limit: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Vec<WorkoutResponse>>> {
    let limit = q.limit.unwrap_or(50);
    let workouts = sqlx::query_as::<_, WorkoutRow>(
        "SELECT * FROM workouts WHERE user_id = ? ORDER BY started_at DESC LIMIT ?",
    )
    .bind(uuid_to_db(&user.id))
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    let mut out = Vec::with_capacity(workouts.len());
    for w in workouts {
        out.push(to_response(&state.pool, w).await?);
    }
    Ok(Json(out))
}

async fn detail(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<Json<WorkoutResponse>> {
    let workout = resolve_workout(&state.pool, &user.id, &id).await?;
    Ok(Json(to_response(&state.pool, workout).await?))
}

async fn create(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(dto): Json<CreateDto>,
) -> ApiResult<Json<WorkoutResponse>> {
    let workout_id = Uuid::new_v4();
    let started_at = dto.started_at.unwrap_or_else(Utc::now);
    let now = now_epoch();

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO workouts (id, user_id, name, started_at, ended_at, duration_minutes, \
         notes, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'app', ?)",
    )
    .bind(uuid_to_db(&workout_id))
    .bind(uuid_to_db(&user.id))
    .bind(&dto.name)
    .bind(dt_to_epoch(&started_at))
    .bind(dto.ended_at.as_ref().map(dt_to_epoch))
    .bind(dto.duration_minutes)
    .bind(&dto.notes)
    .bind(now)
    .execute(&mut *tx)
    .await?;

    for (index, ex) in dto.exercises.unwrap_or_default().into_iter().enumerate() {
        let exercise_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO exercises (id, workout_id, name, exercise_type, sort_order, created_at) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid_to_db(&exercise_id))
        .bind(uuid_to_db(&workout_id))
        .bind(&ex.name)
        .bind(&ex.exercise_type)
        .bind(ex.sort_order.unwrap_or(index as i64))
        .bind(now)
        .execute(&mut *tx)
        .await?;

        for (set_idx, set) in ex.sets.unwrap_or_default().into_iter().enumerate() {
            sqlx::query(
                "INSERT INTO exercise_sets (id, exercise_id, set_number, reps, weight_lbs, \
                 duration_seconds, distance_miles, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(uuid_to_db(&Uuid::new_v4()))
            .bind(uuid_to_db(&exercise_id))
            .bind(set.set_number.unwrap_or(set_idx as i64 + 1))
            .bind(set.reps)
            .bind(set.weight_lbs)
            .bind(set.duration_seconds)
            .bind(set.distance_miles)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;

    let workout = sqlx::query_as::<_, WorkoutRow>("SELECT * FROM workouts WHERE id = ?")
        .bind(uuid_to_db(&workout_id))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(to_response(&state.pool, workout).await?))
}

async fn update(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
    Json(dto): Json<UpdateDto>,
) -> ApiResult<Json<WorkoutResponse>> {
    let workout = resolve_workout(&state.pool, &user.id, &id).await?;

    // Partial update: only fields present in the body change (like Swift).
    let mut sets = Vec::new();
    let mut sql = String::from("UPDATE workouts SET id = id");
    if dto.name.is_some() {
        sql.push_str(", name = ?");
        sets.push("name");
    }
    if dto.ended_at.is_some() {
        sql.push_str(", ended_at = ?");
        sets.push("ended_at");
    }
    if dto.duration_minutes.is_some() {
        sql.push_str(", duration_minutes = ?");
        sets.push("duration_minutes");
    }
    if dto.notes.is_some() {
        sql.push_str(", notes = ?");
        sets.push("notes");
    }
    sql.push_str(" WHERE id = ?");

    let mut query = sqlx::query(&sql);
    for field in &sets {
        query = match *field {
            "name" => query.bind(dto.name.as_ref().unwrap()),
            "ended_at" => query.bind(dt_to_epoch(dto.ended_at.as_ref().unwrap())),
            "duration_minutes" => query.bind(dto.duration_minutes.unwrap()),
            "notes" => query.bind(dto.notes.as_ref().unwrap()),
            _ => unreachable!(),
        };
    }
    query.bind(uuid_to_db(&workout.id)).execute(&state.pool).await?;

    let workout = sqlx::query_as::<_, WorkoutRow>("SELECT * FROM workouts WHERE id = ?")
        .bind(uuid_to_db(&workout.id))
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(to_response(&state.pool, workout).await?))
}

async fn delete(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let workout = resolve_workout(&state.pool, &user.id, &id).await?;
    sqlx::query("DELETE FROM workouts WHERE id = ?")
        .bind(uuid_to_db(&workout.id))
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
