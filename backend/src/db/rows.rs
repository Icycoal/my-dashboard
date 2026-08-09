//! Typed row structs for each table, converting Fluent's storage encodings
//! (TEXT UUIDs, REAL epoch dates) at the row boundary so route code works
//! with real types.

use chrono::{DateTime, Utc};
use sqlx::sqlite::SqliteRow;
use sqlx::{FromRow, Row};
use uuid::Uuid;

use super::codec::{epoch_to_dt, epoch_to_dt_opt};

fn get_uuid(row: &SqliteRow, col: &str) -> Result<Uuid, sqlx::Error> {
    let raw: String = row.try_get(col)?;
    Uuid::parse_str(&raw).map_err(|e| sqlx::Error::ColumnDecode {
        index: col.into(),
        source: Box::new(e),
    })
}

fn get_uuid_opt(row: &SqliteRow, col: &str) -> Result<Option<Uuid>, sqlx::Error> {
    let raw: Option<String> = row.try_get(col)?;
    raw.map(|r| {
        Uuid::parse_str(&r).map_err(|e| sqlx::Error::ColumnDecode {
            index: col.into(),
            source: Box::new(e),
        })
    })
    .transpose()
}

fn get_dt(row: &SqliteRow, col: &str) -> Result<DateTime<Utc>, sqlx::Error> {
    let raw: f64 = row.try_get(col)?;
    Ok(epoch_to_dt(raw))
}

fn get_dt_opt(row: &SqliteRow, col: &str) -> Result<Option<DateTime<Utc>>, sqlx::Error> {
    let raw: Option<f64> = row.try_get(col)?;
    Ok(epoch_to_dt_opt(raw))
}

pub struct UserRow {
    pub id: Uuid,
    pub name: String,
    pub phone_number: Option<String>,
    pub email: String,
    pub password_hash: String,
    pub timezone: String,
    pub sms_reminders_enabled: bool,
    pub last_prompt_type: Option<String>,
    pub last_prompt_at: Option<DateTime<Utc>>,
}

impl FromRow<'_, SqliteRow> for UserRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            name: row.try_get("name")?,
            phone_number: row.try_get("phone_number")?,
            email: row.try_get("email")?,
            password_hash: row.try_get("password_hash")?,
            timezone: row.try_get("timezone")?,
            sms_reminders_enabled: row.try_get::<i64, _>("sms_reminders_enabled")? != 0,
            last_prompt_type: row.try_get("last_prompt_type")?,
            last_prompt_at: get_dt_opt(row, "last_prompt_at")?,
        })
    }
}

pub struct WeightEntryRow {
    pub id: Uuid,
    pub user_id: Uuid,
    pub weight_lbs: f64,
    pub logged_at: DateTime<Utc>,
    pub source: String,
    pub created_at: Option<DateTime<Utc>>,
}

impl FromRow<'_, SqliteRow> for WeightEntryRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            user_id: get_uuid(row, "user_id")?,
            weight_lbs: row.try_get("weight_lbs")?,
            logged_at: get_dt(row, "logged_at")?,
            source: row.try_get("source")?,
            created_at: get_dt_opt(row, "created_at")?,
        })
    }
}

pub struct WorkoutRow {
    pub id: Uuid,
    pub name: Option<String>,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub duration_minutes: Option<i64>,
    pub notes: Option<String>,
    pub source: String,
}

impl FromRow<'_, SqliteRow> for WorkoutRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            name: row.try_get("name")?,
            started_at: get_dt(row, "started_at")?,
            ended_at: get_dt_opt(row, "ended_at")?,
            duration_minutes: row.try_get("duration_minutes")?,
            notes: row.try_get("notes")?,
            source: row.try_get("source")?,
        })
    }
}

pub struct ExerciseRow {
    pub id: Uuid,
    pub workout_id: Uuid,
    pub name: String,
    pub exercise_type: String,
    pub sort_order: i64,
}

impl FromRow<'_, SqliteRow> for ExerciseRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            workout_id: get_uuid(row, "workout_id")?,
            name: row.try_get("name")?,
            exercise_type: row.try_get("exercise_type")?,
            sort_order: row.try_get("sort_order")?,
        })
    }
}

pub struct ExerciseSetRow {
    pub id: Uuid,
    pub exercise_id: Uuid,
    pub set_number: i64,
    pub reps: Option<i64>,
    pub weight_lbs: Option<f64>,
    pub duration_seconds: Option<i64>,
    pub distance_miles: Option<f64>,
}

impl FromRow<'_, SqliteRow> for ExerciseSetRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            exercise_id: get_uuid(row, "exercise_id")?,
            set_number: row.try_get("set_number")?,
            reps: row.try_get("reps")?,
            weight_lbs: row.try_get("weight_lbs")?,
            duration_seconds: row.try_get("duration_seconds")?,
            distance_miles: row.try_get("distance_miles")?,
        })
    }
}

pub struct FoodLogRow {
    pub id: Uuid,
    pub meal_type: Option<String>,
    pub logged_at: DateTime<Utc>,
    pub notes: Option<String>,
    pub source: String,
}

impl FromRow<'_, SqliteRow> for FoodLogRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            meal_type: row.try_get("meal_type")?,
            logged_at: get_dt(row, "logged_at")?,
            notes: row.try_get("notes")?,
            source: row.try_get("source")?,
        })
    }
}

pub struct FoodItemRow {
    pub id: Uuid,
    pub food_log_id: Uuid,
    pub name: String,
    pub usda_fdc_id: Option<i64>,
    pub serving_size: Option<f64>,
    pub serving_unit: Option<String>,
    pub calories: Option<f64>,
    pub protein_g: Option<f64>,
    pub carbs_g: Option<f64>,
    pub fat_g: Option<f64>,
    pub fiber_g: Option<f64>,
}

impl FromRow<'_, SqliteRow> for FoodItemRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            food_log_id: get_uuid(row, "food_log_id")?,
            name: row.try_get("name")?,
            usda_fdc_id: row.try_get("usda_fdc_id")?,
            serving_size: row.try_get("serving_size")?,
            serving_unit: row.try_get("serving_unit")?,
            calories: row.try_get("calories")?,
            protein_g: row.try_get("protein_g")?,
            carbs_g: row.try_get("carbs_g")?,
            fat_g: row.try_get("fat_g")?,
            fiber_g: row.try_get("fiber_g")?,
        })
    }
}

pub struct PlaidItemRow {
    pub id: Uuid,
    pub access_token: String,
    pub institution_id: String,
    pub institution_name: String,
    pub accounts_json: String,
    pub sync_cursor: Option<String>,
    pub last_synced_at: Option<DateTime<Utc>>,
}

impl FromRow<'_, SqliteRow> for PlaidItemRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: get_uuid(row, "id")?,
            access_token: row.try_get("access_token")?,
            institution_id: row.try_get("institution_id")?,
            institution_name: row.try_get("institution_name")?,
            accounts_json: row.try_get("accounts_json")?,
            sync_cursor: row.try_get("sync_cursor")?,
            last_synced_at: get_dt_opt(row, "last_synced_at")?,
        })
    }
}

pub struct SmsMessageRow {
    pub id: Uuid,
    pub user_id: Option<Uuid>,
}

impl FromRow<'_, SqliteRow> for SmsMessageRow {
    fn from_row(row: &SqliteRow) -> Result<Self, sqlx::Error> {
        Ok(Self { id: get_uuid(row, "id")?, user_id: get_uuid_opt(row, "user_id")? })
    }
}
