//! Thin wrapper around the IBKR Client Portal Gateway REST API
//! (port of IBKRService.swift). The gateway 403s non-browser clients, so
//! every request spoofs a Chrome User-Agent.

use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::state::AppState;

const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/// Dedicated client for the gateway: its default conf.yaml serves HTTPS with a
/// self-signed cert (listenSsl: true), which the shared `state.http` client
/// rejects — making the gateway look unreachable even when it's running fine.
/// Localhost-only, so accepting the invalid cert is safe here.
fn ibkr_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .danger_accept_invalid_certs(true)
            .timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build IBKR HTTP client")
    })
}

#[derive(Deserialize)]
struct AuthStatus {
    authenticated: Option<bool>,
}

#[derive(Deserialize)]
pub struct AccountInfo {
    pub id: String,
}

#[derive(Serialize, Deserialize)]
pub struct SummaryField {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct SummaryResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub netliquidation: Option<SummaryField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub totalcashvalue: Option<SummaryField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buyingpower: Option<SummaryField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grosspositionvalue: Option<SummaryField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unrealizedpnl: Option<SummaryField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub realizedpnl: Option<SummaryField>,
}

#[derive(Serialize, Deserialize)]
pub struct PositionResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conid: Option<i64>,
    #[serde(rename = "contractDesc")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_desc: Option<String>,
    #[serde(rename = "assetClass")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<f64>,
    #[serde(rename = "mktPrice")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mkt_price: Option<f64>,
    #[serde(rename = "mktValue")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mkt_value: Option<f64>,
    #[serde(rename = "avgCost")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avg_cost: Option<f64>,
    #[serde(rename = "unrealizedPnl")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unrealized_pnl: Option<f64>,
    #[serde(rename = "realizedPnl")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub realized_pnl: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct TradeResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commission: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trade_time_r: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub company_name: Option<String>,
}

#[derive(Deserialize)]
pub struct PnLAccountData {
    pub dpl: Option<f64>,
    pub upl: Option<f64>,
    pub nl: Option<f64>,
}

#[derive(Deserialize)]
pub struct PnLResponse {
    pub upnl: Option<std::collections::HashMap<String, PnLAccountData>>,
}

fn base(state: &AppState) -> &str {
    &state.config.ibkr_gateway_url
}

async fn get(state: &AppState, path: &str) -> Result<reqwest::Response, ApiError> {
    let resp = ibkr_client()
        .get(format!("{}{path}", base(state)))
        .header(reqwest::header::USER_AGENT, BROWSER_UA)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        tracing::warn!("IBKR gateway error {status} at {path}: {body}");
        return Err(ApiError::bad_gateway(format!(
            "IBKR gateway: {} {}",
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        )));
    }
    Ok(resp)
}

async fn post_quietly(state: &AppState, path: &str) {
    let _ = ibkr_client()
        .post(format!("{}{path}", base(state)))
        .header(reqwest::header::USER_AGENT, BROWSER_UA)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await;
}

/// Must be called once per session after login before any portfolio/iserver
/// endpoints; skipping it causes 403s on all subsequent calls.
pub async fn init_session(state: &AppState) {
    let _ = get(state, "/v1/api/iserver/accounts").await;
}

enum AuthProbe {
    Authed,
    NotAuthed,
    /// 401/403 — could mean "not logged in" OR "logged in via browser but the
    /// API session isn't initialized yet" (the gateway 401s API clients after
    /// a fresh login until /iserver/accounts is hit once — see init_session).
    Denied,
}

async fn probe_auth_status(state: &AppState) -> Result<AuthProbe, ApiError> {
    let resp = ibkr_client()
        .get(format!("{}/v1/api/iserver/auth/status", base(state)))
        .header(reqwest::header::USER_AGENT, BROWSER_UA)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?; // connection error → truly unreachable

    if resp.status().is_success() {
        let status: AuthStatus = resp.json().await.unwrap_or(AuthStatus { authenticated: None });
        return Ok(if status.authenticated == Some(true) { AuthProbe::Authed } else { AuthProbe::NotAuthed });
    }
    let code = resp.status();
    if code != reqwest::StatusCode::UNAUTHORIZED && code != reqwest::StatusCode::FORBIDDEN {
        tracing::warn!("IBKR auth/status unexpected response: {code}");
    }
    Ok(AuthProbe::Denied)
}

/// Err = gateway unreachable (connection refused). Ok(false) = gateway up but
/// no authenticated session. A 401/403 alone is ambiguous: the user may have
/// just logged in through the browser while the API session is uninitialized —
/// so poke /iserver/accounts (which initializes it) and re-probe before
/// reporting "not authenticated".
pub async fn is_authenticated(state: &AppState) -> Result<bool, ApiError> {
    match probe_auth_status(state).await? {
        AuthProbe::Authed => Ok(true),
        AuthProbe::NotAuthed => Ok(false),
        AuthProbe::Denied => {
            let _ = ibkr_client()
                .get(format!("{}/v1/api/iserver/accounts", base(state)))
                .header(reqwest::header::USER_AGENT, BROWSER_UA)
                .header(reqwest::header::ACCEPT, "application/json")
                .send()
                .await;
            Ok(matches!(probe_auth_status(state).await?, AuthProbe::Authed))
        }
    }
}

/// A browser login only establishes the SSO/web session; portfolio endpoints
/// need the brokerage session, triggered explicitly and polled up to ~10s.
pub async fn ensure_brokerage_session(state: &AppState) -> Result<(), ApiError> {
    if is_authenticated(state).await? {
        return Ok(());
    }
    post_quietly(state, "/v1/api/iserver/reauthenticate").await;
    for _ in 0..6 {
        tokio::time::sleep(Duration::from_millis(1700)).await;
        if is_authenticated(state).await.unwrap_or(false) {
            return Ok(());
        }
    }
    Err(ApiError::service_unavailable(format!(
        "IBKR gateway not authenticated. Open {} and log in, then click Sync.",
        base(state)
    )))
}

pub async fn fetch_accounts(state: &AppState) -> Result<Vec<String>, ApiError> {
    let resp = get(state, "/v1/api/portfolio/accounts").await?;
    let accounts: Vec<AccountInfo> = resp.json().await?;
    Ok(accounts.into_iter().map(|a| a.id).collect())
}

pub async fn fetch_summary(state: &AppState, account_id: &str) -> Result<SummaryResponse, ApiError> {
    let resp = get(state, &format!("/v1/api/portfolio/{account_id}/summary")).await?;
    Ok(resp.json().await?)
}

pub async fn fetch_positions(
    state: &AppState,
    account_id: &str,
) -> Result<Vec<PositionResponse>, ApiError> {
    let mut all = Vec::new();
    let mut page = 0;
    loop {
        let resp = get(state, &format!("/v1/api/portfolio/{account_id}/positions/{page}")).await?;
        let page_data: Vec<PositionResponse> = resp.json().await?;
        let count = page_data.len();
        all.extend(page_data);
        if count < 30 {
            break;
        }
        page += 1;
    }
    Ok(all)
}

pub async fn fetch_trades(state: &AppState) -> Result<Vec<TradeResponse>, ApiError> {
    let resp = get(state, "/v1/api/iserver/account/trades").await?;
    Ok(resp.json().await.unwrap_or_default())
}

/// Keepalive ping — IBKR expires the brokerage session after a few minutes idle.
pub async fn tickle(state: &AppState) {
    post_quietly(state, "/v1/api/tickle").await;
}

pub async fn fetch_pnl(state: &AppState) -> Result<PnLResponse, ApiError> {
    post_quietly(state, "/v1/api/tickle").await;
    let resp = get(state, "/v1/api/iserver/account/pnl/partitioned").await?;
    Ok(resp.json().await?)
}
