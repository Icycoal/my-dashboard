//! Background task subscribed to the broker's sms.inbound topic; runs
//! messages through the processor and sends confirmations via Twilio when
//! configured (port of SMSConsumer.swift).

use uuid::Uuid;

use crate::db::codec::{now_epoch, uuid_to_db};
use crate::services::broker::{SmsInboundPayload, TOPIC_SMS_INBOUND};
use crate::services::sms_processor;
use crate::services::twilio::Twilio;
use crate::state::AppState;

pub fn start(state: AppState) {
    tracing::info!("SMSConsumer subscribing to {TOPIC_SMS_INBOUND}");
    let mut rx = state.broker.subscribe(TOPIC_SMS_INBOUND);
    tokio::spawn(async move {
        while let Some(data) = rx.recv().await {
            if let Err(e) = handle(&state, &data).await {
                tracing::error!("[smsconsumer] error: {e}");
            }
        }
    });
}

async fn handle(state: &AppState, data: &[u8]) -> anyhow::Result<()> {
    let payload: SmsInboundPayload = serde_json::from_slice(data)?;
    let result = sms_processor::process(state, &payload).await?;

    // Send confirmation via Twilio if configured (Swift gates on ACCOUNT_SID
    // and treats an incompletely-configured Twilio as a logged failure).
    if state.config.twilio_account_sid.is_some() {
        match Twilio::from_config(&state.config) {
            Some(twilio) => {
                match twilio.send(&state.http, &payload.from, &result.reply).await {
                    Ok(()) => {
                        sqlx::query(
                            "INSERT INTO sms_messages (id, from_number, to_number, body, \
                             direction, created_at) VALUES (?, ?, ?, ?, 'outbound', ?)",
                        )
                        .bind(uuid_to_db(&Uuid::new_v4()))
                        .bind(&twilio.from_number)
                        .bind(&payload.from)
                        .bind(&result.reply)
                        .bind(now_epoch())
                        .execute(&state.pool)
                        .await?;
                    }
                    Err(e) => tracing::warn!("Confirmation SMS failed: {e}"),
                }
            }
            None => tracing::warn!(
                "Confirmation SMS failed: Twilio env vars not set (TWILIO_ACCOUNT_SID, \
                 TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER)"
            ),
        }
    } else {
        tracing::info!("[smsconsumer] Would reply: {}", result.reply);
    }
    Ok(())
}
