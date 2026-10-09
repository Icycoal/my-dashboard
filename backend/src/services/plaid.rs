//! Thin wrapper around the Plaid REST API (port of PlaidService.swift).
//! Credentials travel in every JSON body, matching Plaid's auth model.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::error::ApiError;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct ExchangeResponse {
    pub access_token: String,
    pub item_id: String,
}

#[derive(Deserialize)]
pub struct TransactionsSyncResponse {
    pub added: Vec<PlaidTransaction>,
    pub next_cursor: String,
    pub has_more: bool,
}

#[derive(Deserialize)]
pub struct PlaidTransaction {
    pub transaction_id: String,
    pub account_id: String,
    /// Positive = debit from account, negative = credit.
    pub amount: f64,
    /// "YYYY-MM-DD"
    pub date: String,
    pub name: String,
    pub category: Option<Vec<String>>,
    pub pending: Option<bool>,
}

#[derive(Deserialize)]
pub struct BalanceResponse {
    pub accounts: Vec<PlaidBalanceAccount>,
}

#[derive(Deserialize)]
pub struct PlaidBalanceAccount {
    pub account_id: String,
    #[serde(rename = "type")]
    pub account_type: String, // "depository", "credit", "investment", ...
    pub balances: Balances,
}

#[derive(Deserialize)]
pub struct Balances {
    pub current: Option<f64>,
    pub available: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct LinkedAccount {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub account_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtype: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask: Option<String>,
}

async fn post(
    state: &AppState,
    path: &str,
    body: serde_json::Value,
) -> Result<reqwest::Response, ApiError> {
    let resp = state
        .http
        .post(format!("{}{path}", state.config.plaid_base_url))
        .json(&body)
        .send()
        .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        tracing::warn!("Plaid error {status}: {body}");
        return Err(ApiError::bad_gateway(format!("Plaid API error: {body}")));
    }
    Ok(resp)
}

pub async fn create_link_token(state: &AppState, user_id: &str) -> Result<String, ApiError> {
    let resp = post(
        state,
        "/link/token/create",
        json!({
            "client_id": state.config.plaid_client_id,
            "secret": state.config.plaid_secret,
            "user": { "client_user_id": user_id },
            "client_name": "Health & Finances",
            "products": ["transactions"],
            "country_codes": ["US"],
            "language": "en",
        }),
    )
    .await?;
    #[derive(Deserialize)]
    struct LinkTokenResponse {
        link_token: String,
    }
    Ok(resp.json::<LinkTokenResponse>().await?.link_token)
}

pub async fn exchange_public_token(
    state: &AppState,
    public_token: &str,
) -> Result<ExchangeResponse, ApiError> {
    let resp = post(
        state,
        "/item/public_token/exchange",
        json!({
            "client_id": state.config.plaid_client_id,
            "secret": state.config.plaid_secret,
            "public_token": public_token,
        }),
    )
    .await?;
    Ok(resp.json().await?)
}

pub async fn sync_transactions(
    state: &AppState,
    access_token: &str,
    cursor: Option<&str>,
) -> Result<TransactionsSyncResponse, ApiError> {
    let resp = post(
        state,
        "/transactions/sync",
        json!({
            "client_id": state.config.plaid_client_id,
            "secret": state.config.plaid_secret,
            "access_token": access_token,
            "cursor": cursor,
            "count": 500,
        }),
    )
    .await?;
    Ok(resp.json().await?)
}

pub async fn fetch_balances(
    state: &AppState,
    access_token: &str,
) -> Result<BalanceResponse, ApiError> {
    let resp = post(
        state,
        "/accounts/balance/get",
        json!({
            "client_id": state.config.plaid_client_id,
            "secret": state.config.plaid_secret,
            "access_token": access_token,
        }),
    )
    .await?;
    Ok(resp.json().await?)
}
