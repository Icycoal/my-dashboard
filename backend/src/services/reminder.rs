//! SMS reminder scheduler (port of ReminderService.swift): ticks every 60s,
//! fires weigh-in/meal prompts at fixed local hours, only in the first
//! minute of the hour, debounced to once per 8 hours per user.

use chrono::{Timelike, Utc};
use uuid::Uuid;

use crate::db::codec::{dt_to_epoch, now_epoch, uuid_to_db};
use crate::db::rows::UserRow;
use crate::error::ApiError;
use crate::routes::dashboard::start_of_day_in_tz;
use crate::services::twilio::Twilio;
use crate::state::AppState;

const WEIGH_IN_HOUR: u32 = 7;
const BREAKFAST_HOUR: u32 = 9;
const LUNCH_HOUR: u32 = 13;
const DINNER_HOUR: u32 = 19;

pub fn start(state: AppState) {
    // Only run when Twilio is fully configured — otherwise sends would fail
    // every minute (same gate as Swift's ReminderScheduler).
    if !state.config.twilio_configured() {
        tracing::info!("ReminderScheduler disabled — Twilio env vars not set");
        return;
    }
    tracing::info!("ReminderScheduler starting (tick every 60s)");
    tokio::spawn(async move {
        loop {
            if let Err(e) = tick(&state).await {
                tracing::warn!("Reminder tick failed: {e}");
            }
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        }
    });
}

async fn tick(state: &AppState) -> Result<(), ApiError> {
    let users = sqlx::query_as::<_, UserRow>(
        "SELECT * FROM users WHERE sms_reminders_enabled = 1 AND phone_number IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await?;
    for user in users {
        if let Err(e) = check_reminders(state, &user).await {
            tracing::warn!("Reminder failed for {}: {e}", user.email);
        }
    }
    Ok(())
}

async fn check_reminders(state: &AppState, user: &UserRow) -> Result<(), ApiError> {
    let Some(phone) = &user.phone_number else { return Ok(()) };

    let now = Utc::now();
    let (hour, minute) = match user.timezone.parse::<chrono_tz::Tz>() {
        Ok(tz) => {
            let local = now.with_timezone(&tz);
            (local.hour(), local.minute())
        }
        Err(_) => (now.hour(), now.minute()),
    };

    // Only fire during the first minute of each reminder hour
    if minute != 0 {
        return Ok(());
    }
    // Guard: don't re-send the same prompt within 8 hours
    if let Some(last) = user.last_prompt_at {
        if (now - last).num_seconds() < 8 * 3600 {
            return Ok(());
        }
    }

    let start_of_day = dt_to_epoch(&start_of_day_in_tz(&user.timezone));
    match hour {
        WEIGH_IN_HOUR => {
            let (count,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM weight_entries WHERE user_id = ? AND logged_at >= ?",
            )
            .bind(uuid_to_db(&user.id))
            .bind(start_of_day)
            .fetch_one(&state.pool)
            .await?;
            if count == 0 {
                send(
                    state,
                    user,
                    phone,
                    "Good morning! Time to weigh in. Reply with your weight (e.g., 185.5)",
                    "weigh_in",
                )
                .await?;
            }
        }
        BREAKFAST_HOUR | LUNCH_HOUR | DINNER_HOUR => {
            let meal = match hour {
                BREAKFAST_HOUR => "breakfast",
                LUNCH_HOUR => "lunch",
                DINNER_HOUR => "dinner",
                _ => "snack",
            };
            let (count,): (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM food_logs WHERE user_id = ? AND logged_at >= ? \
                 AND meal_type = ?",
            )
            .bind(uuid_to_db(&user.id))
            .bind(start_of_day)
            .bind(meal)
            .fetch_one(&state.pool)
            .await?;
            if count == 0 {
                send(
                    state,
                    user,
                    phone,
                    &format!(
                        "What did you have for {meal}? Just reply with the foods \
                         (e.g., '2 eggs and toast')"
                    ),
                    &format!("meal_{meal}"),
                )
                .await?;
            }
        }
        _ => {}
    }
    Ok(())
}

async fn send(
    state: &AppState,
    user: &UserRow,
    phone: &str,
    body: &str,
    prompt_type: &str,
) -> Result<(), ApiError> {
    let twilio = Twilio::from_config(&state.config).ok_or_else(|| {
        ApiError::internal(
            "Twilio env vars not set (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)",
        )
    })?;
    twilio.send(&state.http, phone, body).await?;

    sqlx::query(
        "INSERT INTO sms_messages (id, user_id, from_number, to_number, body, direction, \
         created_at) VALUES (?, ?, ?, ?, ?, 'outbound', ?)",
    )
    .bind(uuid_to_db(&Uuid::new_v4()))
    .bind(uuid_to_db(&user.id))
    .bind(&twilio.from_number)
    .bind(phone)
    .bind(body)
    .bind(now_epoch())
    .execute(&state.pool)
    .await?;

    sqlx::query("UPDATE users SET last_prompt_type = ?, last_prompt_at = ?, updated_at = ? WHERE id = ?")
        .bind(prompt_type)
        .bind(dt_to_epoch(&Utc::now()))
        .bind(now_epoch())
        .bind(uuid_to_db(&user.id))
        .execute(&state.pool)
        .await?;

    tracing::info!("Sent {prompt_type} reminder to {}", user.email);
    Ok(())
}
