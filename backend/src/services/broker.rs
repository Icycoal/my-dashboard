//! In-process pub/sub, a direct port of Vapor's `InMemoryBroker`
//! (AsyncStream continuations behind a lock → tokio unbounded channels).
//! Messages are not durable; subscribers receive everything published after
//! they subscribe.

use std::collections::HashMap;
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

pub const TOPIC_SMS_INBOUND: &str = "sms.inbound";

/// Matches Swift's `SMSInboundPayload`, JSON-encoded with ISO8601 dates.
#[derive(Serialize, Deserialize)]
pub struct SmsInboundPayload {
    #[serde(rename = "twilioSid")]
    pub twilio_sid: Option<String>,
    pub from: String,
    pub to: String,
    pub body: String,
    #[serde(rename = "receivedAt", with = "crate::serde_util::iso8601")]
    pub received_at: DateTime<Utc>,
}

#[derive(Default)]
pub struct InMemoryBroker {
    topics: Mutex<HashMap<String, Vec<mpsc::UnboundedSender<Vec<u8>>>>>,
}

impl InMemoryBroker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn publish(&self, topic: &str, data: Vec<u8>) {
        let mut topics = self.topics.lock().unwrap();
        if let Some(subs) = topics.get_mut(topic) {
            subs.retain(|tx| tx.send(data.clone()).is_ok());
        }
    }

    pub fn subscribe(&self, topic: &str) -> mpsc::UnboundedReceiver<Vec<u8>> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.topics.lock().unwrap().entry(topic.to_string()).or_default().push(tx);
        rx
    }
}
