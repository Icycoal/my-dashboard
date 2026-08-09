use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, TimeZone, Utc};
use serde::Serialize;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::db::codec::{dt_to_epoch, uuid_to_db};
use crate::db::rows::{WeightEntryRow, WorkoutRow};
use crate::error::ApiResult;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/dashboard/summary", get(summary))
}

#[derive(Serialize)]
struct Summary {
    #[serde(rename = "todayCalories")]
    today_calories: f64,
    #[serde(rename = "todayProteinG")]
    today_protein_g: f64,
    #[serde(rename = "latestWeightLbs")]
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_weight_lbs: Option<f64>,
    #[serde(rename = "latestWeightDate", with = "crate::serde_util::iso8601_opt")]
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_weight_date: Option<DateTime<Utc>>,
    #[serde(rename = "recentWorkouts")]
    recent_workouts: Vec<RecentWorkout>,
}

#[derive(Serialize)]
struct RecentWorkout {
    #[serde(with = "crate::serde_util::uuid_upper")]
    id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(rename = "startedAt", with = "crate::serde_util::iso8601")]
    started_at: DateTime<Utc>,
    #[serde(rename = "durationMinutes")]
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_minutes: Option<i64>,
    #[serde(rename = "exerciseCount")]
    exercise_count: i64,
}

/// Start of today in the user's IANA timezone (falls back to UTC when the
/// stored identifier is invalid; Swift fell back to the server's local zone).
pub fn start_of_day_in_tz(timezone: &str) -> DateTime<Utc> {
    let now = Utc::now();
    match timezone.parse::<chrono_tz::Tz>() {
        Ok(tz) => {
            let local = now.with_timezone(&tz).date_naive();
            tz.from_local_datetime(&local.and_hms_opt(0, 0, 0).unwrap())
                .single()
                .map(|dt| dt.with_timezone(&Utc))
                .unwrap_or(now)
        }
        Err(_) => now.date_naive().and_hms_opt(0, 0, 0).map(|dt| Utc.from_utc_datetime(&dt)).unwrap_or(now),
    }
}

async fn summary(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> ApiResult<Json<Summary>> {
    let user_db_id = uuid_to_db(&user.id);
    let start_of_day = start_of_day_in_tz(&user.timezone);

    // Today's food totals (items of logs since local start-of-day).
    let (today_calories, today_protein_g): (Option<f64>, Option<f64>) = sqlx::query_as(
        "SELECT SUM(fi.calories), SUM(fi.protein_g) FROM food_items fi \
         JOIN food_logs fl ON fi.food_log_id = fl.id \
         WHERE fl.user_id = ? AND fl.logged_at >= ?",
    )
    .bind(&user_db_id)
    .bind(dt_to_epoch(&start_of_day))
    .fetch_one(&state.pool)
    .await?;

    // Latest weight
    let latest = sqlx::query_as::<_, WeightEntryRow>(
        "SELECT * FROM weight_entries WHERE user_id = ? ORDER BY logged_at DESC LIMIT 1",
    )
    .bind(&user_db_id)
    .fetch_optional(&state.pool)
    .await?;

    // Recent workouts (last 5) with exercise counts
    let workouts = sqlx::query_as::<_, WorkoutRow>(
        "SELECT * FROM workouts WHERE user_id = ? ORDER BY started_at DESC LIMIT 5",
    )
    .bind(&user_db_id)
    .fetch_all(&state.pool)
    .await?;

    let mut recent = Vec::with_capacity(workouts.len());
    for w in workouts {
        let (count,): (i64,) =
            sqlx::query_as("SELECT COUNT(*) FROM exercises WHERE workout_id = ?")
                .bind(uuid_to_db(&w.id))
                .fetch_one(&state.pool)
                .await?;
        recent.push(RecentWorkout {
            id: w.id,
            name: w.name,
            started_at: w.started_at,
            duration_minutes: w.duration_minutes,
            exercise_count: count,
        });
    }

    Ok(Json(Summary {
        today_calories: today_calories.unwrap_or(0.0),
        today_protein_g: today_protein_g.unwrap_or(0.0),
        latest_weight_lbs: latest.as_ref().map(|w| w.weight_lbs),
        latest_weight_date: latest.map(|w| w.logged_at),
        recent_workouts: recent,
    }))
}
