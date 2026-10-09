use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Serialize;

use crate::auth::CurrentUser;
use crate::error::{ApiError, ApiResult};
use crate::services::ibkr;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ibkr/status", get(status))
        .route("/ibkr/portfolio", get(portfolio))
        .route("/ibkr/gateway/start", post(start_gateway))
}

// MARK: GET /ibkr/status

#[derive(Serialize)]
struct StatusResponse {
    #[serde(rename = "gatewayReachable")]
    gateway_reachable: bool,
    authenticated: bool,
    #[serde(rename = "gatewayURL")]
    gateway_url: String,
}

async fn status(
    State(state): State<AppState>,
    CurrentUser(_user): CurrentUser,
) -> ApiResult<Json<StatusResponse>> {
    let gateway_url = state.config.ibkr_gateway_url.clone();
    Ok(Json(match ibkr::is_authenticated(&state).await {
        Ok(authed) => StatusResponse {
            gateway_reachable: true,
            authenticated: authed,
            gateway_url,
        },
        Err(_) => StatusResponse {
            gateway_reachable: false,
            authenticated: false,
            gateway_url,
        },
    }))
}

// MARK: GET /ibkr/portfolio

#[derive(Serialize)]
struct AccountData {
    summary: ibkr::SummaryResponse,
    positions: Vec<ibkr::PositionResponse>,
}

#[derive(Serialize)]
struct PnLEntry {
    #[serde(rename = "dailyPnl")]
    #[serde(skip_serializing_if = "Option::is_none")]
    daily_pnl: Option<f64>,
    #[serde(rename = "unrealizedPnl")]
    #[serde(skip_serializing_if = "Option::is_none")]
    unrealized_pnl: Option<f64>,
    #[serde(rename = "realizedPnl")]
    #[serde(skip_serializing_if = "Option::is_none")]
    realized_pnl: Option<f64>,
}

#[derive(Serialize)]
struct PortfolioResponse {
    accounts: HashMap<String, AccountData>,
    trades: Vec<ibkr::TradeResponse>,
    pnl: HashMap<String, PnLEntry>,
}

async fn portfolio(
    State(state): State<AppState>,
    CurrentUser(_user): CurrentUser,
) -> ApiResult<Json<PortfolioResponse>> {
    // Brings up the brokerage session (reauth + poll) if a fresh login only
    // left the SSO session established; throws if not logged in at all.
    ibkr::ensure_brokerage_session(&state).await?;
    ibkr::init_session(&state).await;

    let account_ids = ibkr::fetch_accounts(&state).await?;
    let mut accounts = HashMap::new();
    for id in account_ids {
        // Summary and positions fetched concurrently, like Swift's async let.
        let (summary, positions) = tokio::try_join!(
            ibkr::fetch_summary(&state, &id),
            ibkr::fetch_positions(&state, &id),
        )?;
        accounts.insert(id, AccountData { summary, positions });
    }

    let trades = ibkr::fetch_trades(&state).await?;
    let pnl_resp = ibkr::fetch_pnl(&state).await?;
    let pnl = pnl_resp
        .upnl
        .unwrap_or_default()
        .into_iter()
        .map(|(k, v)| {
            (k, PnLEntry { daily_pnl: v.dpl, unrealized_pnl: v.upl, realized_pnl: v.nl })
        })
        .collect();

    Ok(Json(PortfolioResponse { accounts, trades, pnl }))
}

// MARK: POST /ibkr/gateway/start

async fn start_gateway(
    State(state): State<AppState>,
    CurrentUser(_user): CurrentUser,
) -> ApiResult<StatusCode> {
    // Self-healing connect: only do as much as the current state requires.
    match ibkr::is_authenticated(&state).await {
        // Already running and authenticated — nothing to do.
        Ok(true) => return Ok(StatusCode::OK),
        // Gateway is up but the session lapsed (IBKR expires them daily).
        // Try to revive the brokerage session without a fresh browser login.
        Ok(false) => {
            if ibkr::ensure_brokerage_session(&state).await.is_ok() {
                return Ok(StatusCode::OK);
            }
            return Ok(StatusCode::ACCEPTED); // running, but needs a browser login
        }
        // Unreachable — fall through and actually launch it.
        Err(_) => {}
    }

    let gateway_path = state.config.ibkr_gateway_path.clone().unwrap_or_else(|| {
        format!("{}/Downloads/clientportal.gw", std::env::var("HOME").unwrap_or_default())
    });

    // spawn() succeeds as long as the shell/launcher exists — even if the gateway's
    // own launch script is missing, the process just dies silently and the UI sits
    // at "Starting…" forever. Verify the install up front so the user gets an
    // actionable error instead. The gateway ships both a Unix launcher (run.sh,
    // invoked via /bin/sh) and a Windows one (run.bat, invoked via cmd /c) —
    // native Windows runs (outside the Linux container) need the latter.
    #[cfg(windows)]
    let (shell, launcher, conf) = ("cmd", "bin\\run.bat", "root\\conf.yaml");
    #[cfg(not(windows))]
    let (shell, launcher, conf) = ("/bin/sh", "bin/run.sh", "root/conf.yaml");

    let launcher_path = std::path::Path::new(&gateway_path).join(launcher);
    if !launcher_path.exists() {
        return Err(ApiError::internal(format!(
            "IBKR Client Portal Gateway not found at {gateway_path} (missing {launcher}). \
             Download it from IBKR or set IBKR_GATEWAY_PATH in backend/.env."
        )));
    }

    // Non-blocking spawn — the gateway keeps running in the background.
    #[cfg(windows)]
    let spawn_result = std::process::Command::new(shell)
        .args(["/c", launcher, conf])
        .current_dir(&gateway_path)
        .spawn();
    #[cfg(not(windows))]
    let spawn_result = std::process::Command::new(shell)
        .args([launcher, conf])
        .current_dir(&gateway_path)
        .spawn();

    spawn_result.map_err(|e| {
        ApiError::internal(format!("Could not launch gateway at {gateway_path}: {e}"))
    })?;

    Ok(StatusCode::ACCEPTED)
}
