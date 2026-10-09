//! Port of FinanceController.swift. The finance state is a schema-less JSON
//! blob per user; transactions live in typed rows and are merged back into
//! the blob on read so clients see the pre-split shape.

use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde_json::{Map, Value};
use sqlx::{Sqlite, SqlitePool, Transaction};
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::db::codec::{now_epoch, uuid_to_db};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/finances/data", get(fetch).post(save))
        .route("/finances/transactions/sync", post(sync_transactions))
}

fn as_object_array(value: Option<&Value>) -> Option<Vec<Map<String, Value>>> {
    // Mirrors Swift's `as? [[String: Any]]`: every element must be an object.
    let arr = value?.as_array()?;
    arr.iter().map(|v| v.as_object().cloned()).collect()
}

// MARK: GET /finances/data

async fn fetch(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> ApiResult<Response> {
    let user_db_id = uuid_to_db(&user.id);
    let record: Option<(String, String)> =
        sqlx::query_as("SELECT id, data FROM finance_states WHERE user_id = ?")
            .bind(&user_db_id)
            .fetch_optional(&state.pool)
            .await?;

    let mut db_state: Map<String, Value> = record
        .as_ref()
        .and_then(|(_, data)| serde_json::from_str::<Value>(data).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    // Lazy migration: blobs written before the split still carry transactions.
    if let Some(legacy) = as_object_array(db_state.get("transactions")) {
        replace_transactions(&state.pool, &user.id, &legacy).await?;
        db_state.remove("transactions");
        if let Some((record_id, _)) = &record {
            sqlx::query("UPDATE finance_states SET data = ?, updated_at = ? WHERE id = ?")
                .bind(Value::Object(db_state.clone()).to_string())
                .bind(now_epoch())
                .bind(record_id)
                .execute(&state.pool)
                .await?;
        }
    }

    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT data FROM finance_transactions WHERE user_id = ? \
         ORDER BY year ASC, month ASC, day ASC",
    )
    .bind(&user_db_id)
    .fetch_all(&state.pool)
    .await?;
    let transactions: Vec<Value> = rows
        .into_iter()
        .filter_map(|(data,)| serde_json::from_str(&data).ok())
        .collect();
    db_state.insert("transactions".into(), Value::Array(transactions));

    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        Value::Object(db_state).to_string(),
    )
        .into_response())
}

// MARK: POST /finances/data

async fn save(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    raw: String,
) -> ApiResult<StatusCode> {
    if raw.is_empty() {
        return Err(ApiError::bad_request("empty body"));
    }

    let mut posted: Map<String, Value> = serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .ok_or_else(|| ApiError::bad_request("invalid body"))?;

    // Transactions live in their own rows — split out and synced separately
    // (matching Swift exactly), never merged into the blob below.
    if let Some(txns) = as_object_array(posted.get("transactions")) {
        replace_transactions(&state.pool, &user.id, &txns).await?;
        posted.remove("transactions");
    }

    let now = now_epoch();
    let existing: Option<(String, String)> =
        sqlx::query_as("SELECT id, data FROM finance_states WHERE user_id = ?")
            .bind(uuid_to_db(&user.id))
            .fetch_optional(&state.pool)
            .await?;

    // Merge the posted top-level keys over whatever's already stored, so a
    // partial save (e.g. only `budgets` changed) never clobbers the rest of
    // the blob. Posting the full state still behaves like a full overwrite.
    //
    // If the stored blob fails to parse, we must NOT silently fall back to an
    // empty object — merging a small partial save into "nothing" would wipe
    // out every field the request didn't mention. Fail loudly instead so a
    // corrupt row surfaces immediately rather than getting quietly replaced.
    let merged = if let Some((_, existing_data)) = &existing {
        let existing_value: Value = serde_json::from_str(existing_data).map_err(|e| {
            ApiError::internal(format!("stored finance_states row is not valid JSON: {e}"))
        })?;
        let mut base = existing_value
            .as_object()
            .cloned()
            .ok_or_else(|| ApiError::internal("stored finance_states row is not a JSON object"))?;
        base.extend(posted);
        base
    } else {
        posted
    };
    let to_store = Value::Object(merged).to_string();

    if let Some((id, _)) = existing {
        sqlx::query("UPDATE finance_states SET data = ?, updated_at = ? WHERE id = ?")
            .bind(&to_store)
            .bind(now)
            .bind(&id)
            .execute(&state.pool)
            .await?;
    } else {
        sqlx::query(
            "INSERT INTO finance_states (id, user_id, data, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(uuid_to_db(&Uuid::new_v4()))
        .bind(uuid_to_db(&user.id))
        .bind(&to_store)
        .bind(now)
        .bind(now)
        .execute(&state.pool)
        .await?;
    }

    Ok(StatusCode::NO_CONTENT)
}

// MARK: POST /finances/transactions/sync
// Body: { "upserts": [Transaction], "deletes": [clientId] }

async fn sync_transactions(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    raw: String,
) -> ApiResult<StatusCode> {
    let dict = serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .ok_or_else(|| ApiError::bad_request("invalid body"))?;

    let upserts = as_object_array(dict.get("upserts")).unwrap_or_default();
    let deletes: Vec<String> = dict
        .get("deletes")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();

    let mut tx = state.pool.begin().await?;
    for obj in &upserts {
        upsert_transaction(&mut tx, &user.id, obj).await?;
    }
    if !deletes.is_empty() {
        let placeholders = vec!["?"; deletes.len()].join(", ");
        let sql = format!(
            "DELETE FROM finance_transactions WHERE user_id = ? AND client_id IN ({placeholders})"
        );
        let mut q = sqlx::query(&sql).bind(uuid_to_db(&user.id));
        for d in &deletes {
            q = q.bind(d);
        }
        q.execute(&mut *tx).await?;
    }
    tx.commit().await?;

    Ok(StatusCode::NO_CONTENT)
}

// MARK: Helpers

/// NSNumber-style extraction: numbers pass through, anything else defaults.
fn num_f64(obj: &Map<String, Value>, key: &str) -> f64 {
    obj.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn num_i64(obj: &Map<String, Value>, key: &str) -> i64 {
    obj.get(key).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))).unwrap_or(0)
}

async fn upsert_transaction(
    tx: &mut Transaction<'_, Sqlite>,
    user_id: &Uuid,
    obj: &Map<String, Value>,
) -> ApiResult<()> {
    let Some(client_id) = obj.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Ok(()); // Swift silently skips rows without an id
    };
    let category = obj.get("category").and_then(Value::as_str).unwrap_or("");
    let amount = num_f64(obj, "amount");
    let year = num_i64(obj, "year");
    let month = num_i64(obj, "month");
    let day = num_i64(obj, "day");
    let data = Value::Object(obj.clone()).to_string();
    let now = now_epoch();

    let existing: Option<(String,)> = sqlx::query_as(
        "SELECT id FROM finance_transactions WHERE user_id = ? AND client_id = ?",
    )
    .bind(uuid_to_db(user_id))
    .bind(client_id)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some((id,)) = existing {
        sqlx::query(
            "UPDATE finance_transactions SET category = ?, amount = ?, year = ?, month = ?, \
             day = ?, data = ?, updated_at = ? WHERE id = ?",
        )
        .bind(category)
        .bind(amount)
        .bind(year)
        .bind(month)
        .bind(day)
        .bind(&data)
        .bind(now)
        .bind(&id)
        .execute(&mut **tx)
        .await?;
    } else {
        sqlx::query(
            "INSERT INTO finance_transactions (id, user_id, client_id, category, amount, year, \
             month, day, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid_to_db(&Uuid::new_v4()))
        .bind(uuid_to_db(user_id))
        .bind(client_id)
        .bind(category)
        .bind(amount)
        .bind(year)
        .bind(month)
        .bind(day)
        .bind(&data)
        .bind(now)
        .bind(now)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Full-set replace: upserts every transaction in `txns` and deletes the
/// user's rows that aren't in it.
async fn replace_transactions(
    pool: &SqlitePool,
    user_id: &Uuid,
    txns: &[Map<String, Value>],
) -> ApiResult<()> {
    let mut tx = pool.begin().await?;
    let mut keep: Vec<String> = Vec::new();
    for obj in txns {
        if let Some(id) = obj.get("id").and_then(Value::as_str) {
            keep.push(id.to_string());
        }
        upsert_transaction(&mut tx, user_id, obj).await?;
    }
    let existing: Vec<(String, String)> =
        sqlx::query_as("SELECT id, client_id FROM finance_transactions WHERE user_id = ?")
            .bind(uuid_to_db(user_id))
            .fetch_all(&mut *tx)
            .await?;
    for (id, client_id) in existing {
        if !keep.contains(&client_id) {
            sqlx::query("DELETE FROM finance_transactions WHERE id = ?")
                .bind(&id)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}
