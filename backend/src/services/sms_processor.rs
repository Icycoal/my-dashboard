//! Processes an inbound SMS payload: classifies, writes to DB, and returns
//! a confirmation reply (port of SMSProcessor.swift).

use chrono::Utc;
use uuid::Uuid;

use crate::db::codec::{dt_to_epoch, now_epoch, uuid_to_db};
use crate::db::rows::UserRow;
use crate::error::ApiError;
use crate::services::broker::SmsInboundPayload;
use crate::services::sms_parser::{self, MealType, Message};
use crate::services::usda;
use crate::state::AppState;

pub struct ProcessResult {
    pub parsed_type: String,
    pub reply: String,
}

/// Swift's `String.capitalized`: first letter of each word uppercased,
/// the rest lowercased.
fn capitalized(s: &str) -> String {
    s.split(' ')
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => {
                    first.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase()
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_cardio(name: &str) -> bool {
    ["ran", "run", "walk", "swim", "bike", "cycle", "hike", "cardio", "row"]
        .iter()
        .any(|k| name.contains(k))
}

fn local_hour(user: &UserRow) -> u32 {
    use chrono::Timelike;
    match user.timezone.parse::<chrono_tz::Tz>() {
        Ok(tz) => Utc::now().with_timezone(&tz).hour(),
        Err(_) => Utc::now().hour(),
    }
}

pub async fn process(state: &AppState, payload: &SmsInboundPayload) -> Result<ProcessResult, ApiError> {
    // Look up user by phone
    let user = sqlx::query_as::<_, UserRow>("SELECT * FROM users WHERE phone_number = ?")
        .bind(&payload.from)
        .fetch_optional(&state.pool)
        .await?;

    // Store raw message
    let record_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO sms_messages (id, user_id, from_number, to_number, body, direction, \
         twilio_sid, created_at) VALUES (?, ?, ?, ?, ?, 'inbound', ?, ?)",
    )
    .bind(uuid_to_db(&record_id))
    .bind(user.as_ref().map(|u| uuid_to_db(&u.id)))
    .bind(&payload.from)
    .bind(&payload.to)
    .bind(&payload.body)
    .bind(&payload.twilio_sid)
    .bind(now_epoch())
    .execute(&state.pool)
    .await?;

    let finish = |parsed_type: &str, reply: String| ProcessResult {
        parsed_type: parsed_type.to_string(),
        reply,
    };

    let Some(user) = user else {
        mark_processed(state, &record_id, "no_user").await?;
        return Ok(finish(
            "no_user",
            "Sorry, I don't recognize this number. Register an account first.".into(),
        ));
    };

    let result = match sms_parser::classify(&payload.body) {
        Message::Weight { pounds } => {
            sqlx::query(
                "INSERT INTO weight_entries (id, user_id, weight_lbs, logged_at, source, \
                 created_at) VALUES (?, ?, ?, ?, 'sms', ?)",
            )
            .bind(uuid_to_db(&Uuid::new_v4()))
            .bind(uuid_to_db(&user.id))
            .bind(pounds)
            .bind(dt_to_epoch(&Utc::now()))
            .bind(now_epoch())
            .execute(&state.pool)
            .await?;
            finish("weight", format!("Logged weight: {pounds:.1} lbs"))
        }

        Message::Food { description, meal_type } => {
            let meal = meal_type.unwrap_or_else(|| MealType::infer(local_hour(&user)));
            let search_term =
                description.split(',').next().unwrap_or(&description).to_string();

            let log_id = Uuid::new_v4();
            let now = now_epoch();
            sqlx::query(
                "INSERT INTO food_logs (id, user_id, meal_type, logged_at, notes, source, \
                 created_at) VALUES (?, ?, ?, ?, ?, 'sms', ?)",
            )
            .bind(uuid_to_db(&log_id))
            .bind(uuid_to_db(&user.id))
            .bind(meal.as_str())
            .bind(dt_to_epoch(&Utc::now()))
            .bind(&payload.body)
            .bind(now)
            .execute(&state.pool)
            .await?;

            let mut item_name = description.clone();
            let mut calories: Option<f64> = None;
            let top_hit = usda::search(state, &search_term, 1)
                .await
                .ok()
                .and_then(|r| r.foods.into_iter().next());
            if let Some(top) = top_hit {
                let summary = usda::summarize(top);
                sqlx::query(
                    "INSERT INTO food_items (id, food_log_id, name, usda_fdc_id, serving_size, \
                     serving_unit, calories, protein_g, carbs_g, fat_g, fiber_g, \
                     raw_description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(uuid_to_db(&Uuid::new_v4()))
                .bind(uuid_to_db(&log_id))
                .bind(&summary.name)
                .bind(summary.fdc_id)
                .bind(summary.serving_size)
                .bind(&summary.serving_unit)
                .bind(summary.calories)
                .bind(summary.protein_g)
                .bind(summary.carbs_g)
                .bind(summary.fat_g)
                .bind(summary.fiber_g)
                .bind(&description)
                .bind(now)
                .execute(&state.pool)
                .await?;
                item_name = summary.name;
                calories = summary.calories;
            } else {
                sqlx::query(
                    "INSERT INTO food_items (id, food_log_id, name, raw_description, created_at) \
                     VALUES (?, ?, ?, ?, ?)",
                )
                .bind(uuid_to_db(&Uuid::new_v4()))
                .bind(uuid_to_db(&log_id))
                .bind(&description)
                .bind(&description)
                .bind(now)
                .execute(&state.pool)
                .await?;
            }

            let reply = match calories {
                Some(c) => format!("Logged {}: {} ({} cal)", meal.as_str(), item_name, c as i64),
                None => format!("Logged {}: {}", meal.as_str(), item_name),
            };
            finish("food", reply)
        }

        Message::Workout { description, duration_minutes, distance_miles, exercise_name } => {
            let workout_id = Uuid::new_v4();
            let now = now_epoch();
            let workout_name = exercise_name
                .as_deref()
                .map(capitalized)
                .unwrap_or_else(|| "Workout".to_string());
            sqlx::query(
                "INSERT INTO workouts (id, user_id, name, started_at, duration_minutes, notes, \
                 source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'sms', ?)",
            )
            .bind(uuid_to_db(&workout_id))
            .bind(uuid_to_db(&user.id))
            .bind(&workout_name)
            .bind(dt_to_epoch(&Utc::now()))
            .bind(duration_minutes)
            .bind(&description)
            .bind(now)
            .execute(&state.pool)
            .await?;

            if let Some(name) = &exercise_name {
                let exercise_id = Uuid::new_v4();
                let exercise_type = if is_cardio(name) { "cardio" } else { "strength" };
                sqlx::query(
                    "INSERT INTO exercises (id, workout_id, name, exercise_type, sort_order, \
                     created_at) VALUES (?, ?, ?, ?, 0, ?)",
                )
                .bind(uuid_to_db(&exercise_id))
                .bind(uuid_to_db(&workout_id))
                .bind(capitalized(name))
                .bind(exercise_type)
                .bind(now)
                .execute(&state.pool)
                .await?;

                if duration_minutes.is_some() || distance_miles.is_some() {
                    sqlx::query(
                        "INSERT INTO exercise_sets (id, exercise_id, set_number, \
                         duration_seconds, distance_miles, created_at) VALUES (?, ?, 1, ?, ?, ?)",
                    )
                    .bind(uuid_to_db(&Uuid::new_v4()))
                    .bind(uuid_to_db(&exercise_id))
                    .bind(duration_minutes.map(|m| m * 60))
                    .bind(distance_miles)
                    .bind(now)
                    .execute(&state.pool)
                    .await?;
                }
            }

            let mut parts = Vec::new();
            if let Some(name) = &exercise_name {
                parts.push(name.clone());
            }
            if let Some(minutes) = duration_minutes {
                parts.push(format!("{minutes} min"));
            }
            if let Some(miles) = distance_miles {
                parts.push(format!("{miles:.1} mi"));
            }
            finish("workout", format!("Logged workout: {}", parts.join(", ")))
        }

        Message::Unknown => finish(
            "unknown",
            "Sorry, I didn't understand. Try:\n• '185' for weight\n• 'had chicken for lunch' \
             for food\n• 'ran 3 miles' for workout"
                .into(),
        ),
    };

    mark_processed(state, &record_id, &result.parsed_type).await?;
    Ok(result)
}

async fn mark_processed(state: &AppState, record_id: &Uuid, parsed_type: &str) -> Result<(), ApiError> {
    sqlx::query("UPDATE sms_messages SET parsed_type = ?, processed_at = ? WHERE id = ?")
        .bind(parsed_type)
        .bind(now_epoch())
        .bind(uuid_to_db(record_id))
        .execute(&state.pool)
        .await?;
    Ok(())
}
