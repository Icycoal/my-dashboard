use axum::extract::{OriginalUri, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use chrono::Utc;

use crate::error::{ApiError, ApiResult};
use crate::services::broker::{SmsInboundPayload, TOPIC_SMS_INBOUND};
use crate::services::twilio::validate_signature;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/twilio/incoming", post(incoming))
}

/// Twilio posts application/x-www-form-urlencoded and needs a fast (<15s)
/// TwiML reply, so the message is published to the in-process broker and
/// processed asynchronously by the SMS consumer.
async fn incoming(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: String,
) -> ApiResult<Response> {
    let params: Vec<(String, String)> =
        serde_urlencoded::from_str(&body).map_err(|_| ApiError::bad_request("invalid body"))?;
    let param = |name: &str| params.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());

    let (Some(from), Some(to), Some(sms_body)) = (param("From"), param("To"), param("Body"))
    else {
        return Err(ApiError::bad_request("missing form fields"));
    };
    tracing::info!("Incoming SMS from {from}: {sms_body}");

    // Signature validation (optional in dev — disable with TWILIO_VALIDATE_SIGNATURE=0).
    // Matches Swift: only enforced when the auth token is set AND the header is present.
    if state.config.twilio_validate_signature {
        if let (Some(auth_token), Some(signature)) = (
            state.config.twilio_auth_token.as_deref(),
            headers.get("X-Twilio-Signature").and_then(|v| v.to_str().ok()),
        ) {
            let full_url = match &state.config.twilio_webhook_base {
                Some(base) => format!("{base}{}", uri.path()),
                None => uri.to_string(),
            };
            if !validate_signature(&full_url, &params, signature, auth_token) {
                tracing::warn!("Rejected SMS — bad Twilio signature");
                return Err(ApiError::forbidden("Invalid Twilio signature"));
            }
        }
    }

    let payload = SmsInboundPayload {
        twilio_sid: param("MessageSid"),
        from,
        to,
        body: sms_body,
        received_at: Utc::now(),
    };
    let data = serde_json::to_vec(&payload)
        .map_err(|e| ApiError::internal(format!("payload encoding failed: {e}")))?;
    state.broker.publish(TOPIC_SMS_INBOUND, data);

    // Respond immediately with empty TwiML.
    let xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>";
    Ok((StatusCode::OK, [(header::CONTENT_TYPE, "application/xml")], xml).into_response())
}
