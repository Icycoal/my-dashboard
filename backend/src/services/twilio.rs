//! Twilio REST client + webhook signature validation
//! (port of TwilioService.swift).

use base64::Engine;
use hmac::{Hmac, Mac};
use sha1::Sha1;

use crate::config::Config;
use crate::error::ApiError;

pub struct Twilio {
    pub account_sid: String,
    pub auth_token: String,
    pub from_number: String,
}

impl Twilio {
    /// All three env vars are required, like Swift's throwing init.
    pub fn from_config(config: &Config) -> Option<Self> {
        Some(Self {
            account_sid: config.twilio_account_sid.clone()?,
            auth_token: config.twilio_auth_token.clone()?,
            from_number: config.twilio_from_number.clone()?,
        })
    }

    pub async fn send(
        &self,
        http: &reqwest::Client,
        to: &str,
        body: &str,
    ) -> Result<(), ApiError> {
        let url = format!(
            "https://api.twilio.com/2010-04-01/Accounts/{}/Messages.json",
            self.account_sid
        );
        let resp = http
            .post(url)
            .basic_auth(&self.account_sid, Some(&self.auth_token))
            .form(&[("To", to), ("From", &self.from_number), ("Body", body)])
            .send()
            .await?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            tracing::warn!("Twilio send failed {status}: {body}");
            return Err(ApiError::bad_gateway("Twilio send failed"));
        }
        Ok(())
    }
}

/// Validates the X-Twilio-Signature header: HMAC-SHA1 over the full URL
/// followed by each POST param's key+value in sorted key order, base64.
/// https://www.twilio.com/docs/usage/security#validating-requests
pub fn validate_signature(
    url: &str,
    params: &[(String, String)],
    signature: &str,
    auth_token: &str,
) -> bool {
    let mut sorted: Vec<&(String, String)> = params.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut data = url.to_string();
    for (key, value) in sorted {
        data.push_str(key);
        data.push_str(value);
    }
    let mut mac = Hmac::<Sha1>::new_from_slice(auth_token.as_bytes()).expect("hmac accepts any key length");
    mac.update(data.as_bytes());
    let expected = base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes());
    expected == signature
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_matches_twilio_reference_algorithm() {
        // Vector computed independently (python hmac/sha1) for:
        // url + CallSid.. + Digits.. + From.. + To.. concatenated in sorted order.
        let params = vec![
            ("Digits".to_string(), "1234".to_string()),
            ("To".to_string(), "+18005551212".to_string()),
            ("From".to_string(), "+14158675310".to_string()),
            ("CallSid".to_string(), "CA1234567890ABCDE".to_string()),
        ];
        let signed = validate_signature(
            "https://mycompany.com/myapp.php?foo=1&bar=2",
            &params,
            "0fhjrJ0Z81ZoEEBsye8hCG/BQD4=",
            "12345",
        );
        assert!(signed, "known Twilio signature vector must validate");
    }

    #[test]
    fn signature_rejects_tampered_params() {
        let params = vec![("Body".to_string(), "tampered".to_string())];
        assert!(!validate_signature(
            "https://mycompany.com/myapp.php",
            &params,
            "RSOYDt4T1cUTdK1PDd93/VVr8B8=",
            "12345",
        ));
    }
}
