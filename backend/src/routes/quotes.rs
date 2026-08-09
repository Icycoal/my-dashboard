use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::auth::CurrentUser;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/quotes", get(fetch))
}

#[derive(Serialize)]
struct QuoteDto {
    price: f64,
    change: f64,
    #[serde(rename = "changePercent")]
    change_percent: f64,
}

#[derive(Deserialize)]
struct QuotesQuery {
    symbols: Option<String>,
}

async fn fetch(
    State(state): State<AppState>,
    CurrentUser(_user): CurrentUser,
    Query(q): Query<QuotesQuery>,
) -> ApiResult<Json<HashMap<String, QuoteDto>>> {
    let raw = q
        .symbols
        .ok_or_else(|| ApiError::bad_request("symbols query param is required"))?;
    let symbols: Vec<String> = raw
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut out = HashMap::new();
    for symbol in symbols {
        // Per-symbol failures are dropped from the map, matching Swift's try?.
        if let Ok(Some(quote)) = fetch_one(&state, &symbol).await {
            out.insert(symbol, quote);
        }
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
struct ChartResponse {
    chart: Chart,
}

#[derive(Deserialize)]
struct Chart {
    result: Option<Vec<ChartResult>>,
}

#[derive(Deserialize)]
struct ChartResult {
    meta: ChartMeta,
}

#[derive(Deserialize)]
struct ChartMeta {
    #[serde(rename = "regularMarketPrice")]
    regular_market_price: Option<f64>,
    #[serde(rename = "chartPreviousClose")]
    chart_previous_close: Option<f64>,
    #[serde(rename = "previousClose")]
    previous_close: Option<f64>,
}

async fn fetch_one(state: &AppState, symbol: &str) -> Result<Option<QuoteDto>, ApiError> {
    let escaped = urlencoding::encode(symbol);
    let resp = state
        .http
        .get(format!("https://query1.finance.yahoo.com/v8/finance/chart/{escaped}"))
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        )
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?;
    if !resp.status().is_success() {
        tracing::warn!("Yahoo returned {} for {symbol}", resp.status());
        return Ok(None);
    }
    let decoded: ChartResponse = resp.json().await?;
    let Some(meta) = decoded.chart.result.and_then(|r| r.into_iter().next()).map(|r| r.meta)
    else {
        return Ok(None);
    };
    let Some(price) = meta.regular_market_price else {
        return Ok(None);
    };
    let prev_close = meta.previous_close.or(meta.chart_previous_close).unwrap_or(price);
    let change = price - prev_close;
    let change_percent = if prev_close == 0.0 { 0.0 } else { (change / prev_close) * 100.0 };
    Ok(Some(QuoteDto { price, change, change_percent }))
}
