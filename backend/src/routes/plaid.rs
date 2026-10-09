use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete as axum_delete, get, post};
use axum::{Json, Router};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::auth::CurrentUser;
use crate::db::codec::{dt_to_epoch, now_epoch, uuid_to_db};
use crate::db::rows::PlaidItemRow;
use crate::error::{ApiError, ApiResult};
use crate::serde_util::uuid_upper;
use crate::services::plaid::{self, LinkedAccount};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/plaid/create-link-token", post(create_link_token))
        .route("/plaid/exchange-token", post(exchange_token))
        .route("/plaid/accounts", get(list_accounts))
        .route("/plaid/sync", post(sync))
        .route("/plaid/account/{id}", axum_delete(remove_account))
}

#[derive(Serialize)]
struct PlaidAccountResponse {
    id: String,
    #[serde(rename = "institutionId")]
    institution_id: String,
    #[serde(rename = "institutionName")]
    institution_name: String,
    accounts: Vec<LinkedAccount>,
    #[serde(rename = "lastSynced")]
    #[serde(skip_serializing_if = "Option::is_none")]
    last_synced: Option<String>,
}

fn item_to_response(item: PlaidItemRow) -> PlaidAccountResponse {
    let accounts: Vec<LinkedAccount> =
        serde_json::from_str(&item.accounts_json).unwrap_or_default();
    PlaidAccountResponse {
        id: uuid_upper::to_string(&item.id),
        institution_id: item.institution_id,
        institution_name: item.institution_name,
        accounts,
        last_synced: item
            .last_synced_at
            .map(|d| d.to_rfc3339_opts(SecondsFormat::Secs, true)),
    }
}

// MARK: POST /plaid/create-link-token

async fn create_link_token(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> ApiResult<Json<serde_json::Value>> {
    let token = plaid::create_link_token(&state, &uuid_upper::to_string(&user.id)).await?;
    Ok(Json(json!({ "link_token": token })))
}

// MARK: POST /plaid/exchange-token

#[derive(Deserialize)]
struct ExchangeDto {
    public_token: String,
    institution_id: String,
    institution_name: String,
    accounts: Vec<LinkedAccount>,
}

async fn exchange_token(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(dto): Json<ExchangeDto>,
) -> ApiResult<Json<PlaidAccountResponse>> {
    let exchanged = plaid::exchange_public_token(&state, &dto.public_token).await?;
    let accounts_json = serde_json::to_string(&dto.accounts).unwrap_or_else(|_| "[]".into());

    let id = Uuid::new_v4();
    let now = now_epoch();
    sqlx::query(
        "INSERT INTO plaid_items (id, user_id, access_token, item_id, institution_id, \
         institution_name, accounts_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(uuid_to_db(&id))
    .bind(uuid_to_db(&user.id))
    .bind(&exchanged.access_token)
    .bind(&exchanged.item_id)
    .bind(&dto.institution_id)
    .bind(&dto.institution_name)
    .bind(&accounts_json)
    .bind(now)
    .bind(now)
    .execute(&state.pool)
    .await?;

    Ok(Json(PlaidAccountResponse {
        id: uuid_upper::to_string(&id),
        institution_id: dto.institution_id,
        institution_name: dto.institution_name,
        accounts: dto.accounts,
        last_synced: None,
    }))
}

// MARK: GET /plaid/accounts

async fn list_accounts(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> ApiResult<Json<Vec<PlaidAccountResponse>>> {
    let items = sqlx::query_as::<_, PlaidItemRow>("SELECT * FROM plaid_items WHERE user_id = ?")
        .bind(uuid_to_db(&user.id))
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(items.into_iter().map(item_to_response).collect()))
}

// MARK: POST /plaid/sync

#[derive(Serialize)]
struct SyncResponse {
    transactions: Vec<TransactionDto>,
    #[serde(rename = "syncedAt")]
    synced_at: String,
    #[serde(rename = "cashBalance")]
    #[serde(skip_serializing_if = "Option::is_none")]
    cash_balance: Option<f64>,
    /// Institutions whose sync failed (e.g. NO_ACCOUNTS, login required) —
    /// skipped so one broken link doesn't block the rest.
    #[serde(rename = "failedInstitutions")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    failed_institutions: Vec<String>,
    /// Live balance per linked account (Plaid account id → balance; for credit
    /// accounts this is the amount owed).
    #[serde(rename = "accountBalances")]
    account_balances: Vec<AccountBalance>,
}

#[derive(Serialize)]
struct AccountBalance {
    #[serde(rename = "accountId")]
    account_id: String,
    balance: f64,
}

#[derive(Serialize)]
struct TransactionDto {
    id: String,
    #[serde(rename = "plaidTransactionId")]
    plaid_transaction_id: String,
    #[serde(rename = "plaidAccountId")]
    plaid_account_id: String,
    amount: f64,
    year: i64,
    month: i64,
    day: i64,
    description: String,
    category: String,
}

fn parse_date(s: &str) -> Option<(i64, i64, i64)> {
    let parts: Vec<i64> = s.split('-').filter_map(|p| p.parse().ok()).collect();
    (parts.len() == 3).then(|| (parts[0], parts[1], parts[2]))
}

async fn sync(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> ApiResult<Json<SyncResponse>> {
    let items = sqlx::query_as::<_, PlaidItemRow>("SELECT * FROM plaid_items WHERE user_id = ?")
        .bind(uuid_to_db(&user.id))
        .fetch_all(&state.pool)
        .await?;
    let no_items = items.is_empty();

    let mut all_txns = Vec::new();
    let mut total_cash_balance = 0.0;
    let mut failed_institutions = Vec::new();
    let mut cash_incomplete = false;
    let mut account_balances = Vec::new();

    'items: for item in &items {
        let mut cursor = item.sync_cursor.clone();
        let mut has_more = true;
        let txns_before = all_txns.len();
        while has_more {
            let result =
                match plaid::sync_transactions(&state, &item.access_token, cursor.as_deref()).await {
                    Ok(r) => r,
                    Err(e) => {
                        tracing::warn!("Plaid sync failed for {}: {e:?}", item.institution_name);
                        // Drop partial pages; the cursor isn't advanced, so they're re-fetched next time.
                        all_txns.truncate(txns_before);
                        failed_institutions.push(item.institution_name.clone());
                        // Only a failed bank holding checking/savings makes the cash total wrong.
                        let accounts: Vec<LinkedAccount> =
                            serde_json::from_str(&item.accounts_json).unwrap_or_default();
                        if accounts.is_empty() || accounts.iter().any(|a| a.account_type == "depository") {
                            cash_incomplete = true;
                        }
                        continue 'items;
                    }
                };
            cursor = Some(result.next_cursor);
            has_more = result.has_more;

            for tx in result.added {
                if tx.pending.unwrap_or(false) {
                    continue;
                }
                let Some((year, month, day)) = parse_date(&tx.date) else { continue };
                let category = tx
                    .category
                    .as_ref()
                    .and_then(|c| c.first().cloned())
                    .unwrap_or_else(|| "Uncategorized".into());
                all_txns.push(TransactionDto {
                    id: uuid_upper::to_string(&Uuid::new_v4()),
                    plaid_transaction_id: tx.transaction_id,
                    plaid_account_id: tx.account_id,
                    // Plaid: positive amount = money leaving account (expense)
                    amount: -tx.amount,
                    year,
                    month,
                    day,
                    description: tx.name,
                    category,
                });
            }
        }

        sqlx::query(
            "UPDATE plaid_items SET sync_cursor = ?, last_synced_at = ?, updated_at = ? \
             WHERE id = ?",
        )
        .bind(&cursor)
        .bind(dt_to_epoch(&Utc::now()))
        .bind(now_epoch())
        .bind(uuid_to_db(&item.id))
        .execute(&state.pool)
        .await?;

        // Sum balances of all depository accounts (checking + savings);
        // balance failures are ignored, matching Swift's `try?`.
        if let Ok(resp) = plaid::fetch_balances(&state, &item.access_token).await {
            for acct in &resp.accounts {
                let is_cash = acct.account_type == "depository";
                let balance = if is_cash {
                    acct.balances.available.or(acct.balances.current)
                } else {
                    acct.balances.current
                };
                let Some(balance) = balance else { continue };
                if is_cash {
                    total_cash_balance += balance;
                }
                account_balances.push(AccountBalance { account_id: acct.account_id.clone(), balance });
            }
        }
    }

    Ok(Json(SyncResponse {
        transactions: all_txns,
        synced_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
        // A failed bank's checking/savings would be missing from the total — skip the
        // balance update rather than report an understated cash figure.
        cash_balance: if no_items || cash_incomplete { None } else { Some(total_cash_balance) },
        failed_institutions,
        account_balances,
    }))
}

// MARK: DELETE /plaid/account/:id

async fn remove_account(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let result = sqlx::query("DELETE FROM plaid_items WHERE id = ? AND user_id = ?")
        .bind(uuid_to_db(&id))
        .bind(uuid_to_db(&user.id))
        .execute(&state.pool)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}
