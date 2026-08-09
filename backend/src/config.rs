use std::env;

/// All environment configuration, resolved once at boot with the same
/// semantics as the Vapor app (empty string counts as unset where Vapor
/// treated it that way).
#[derive(Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub database_path: String,
    pub jwt_secret: String,
    pub allow_register: bool,
    pub plaid_client_id: String,
    pub plaid_secret: String,
    pub plaid_base_url: String,
    pub usda_api_key: String,
    pub ibkr_gateway_url: String,
    pub ibkr_gateway_path: Option<String>,
    pub twilio_account_sid: Option<String>,
    pub twilio_auth_token: Option<String>,
    pub twilio_from_number: Option<String>,
    pub twilio_validate_signature: bool,
    pub twilio_webhook_base: Option<String>,
}

fn get(key: &str) -> Option<String> {
    env::var(key).ok()
}

fn get_nonempty(key: &str) -> Option<String> {
    env::var(key).ok().filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> Self {
        Self {
            host: get("HOST").unwrap_or_else(|| "127.0.0.1".into()),
            port: get("PORT").and_then(|p| p.parse().ok()).unwrap_or(8080),
            database_path: get("DATABASE_PATH").unwrap_or_else(|| "db.sqlite".into()),
            // Matches configure.swift: empty HEALTH_JWT_SECRET falls back to the dev key.
            jwt_secret: get_nonempty("HEALTH_JWT_SECRET")
                .unwrap_or_else(|| "dev-only-change-me".into()),
            allow_register: get("ALLOW_REGISTER").as_deref() == Some("true"),
            plaid_client_id: get("PLAID_CLIENT_ID").unwrap_or_default(),
            plaid_secret: get("PLAID_SECRET").unwrap_or_default(),
            plaid_base_url: if get("PLAID_ENV").as_deref() == Some("sandbox") {
                "https://sandbox.plaid.com".into()
            } else {
                "https://production.plaid.com".into()
            },
            usda_api_key: get_nonempty("USDA_API_KEY").unwrap_or_else(|| "DEMO_KEY".into()),
            ibkr_gateway_url: get_nonempty("IBKR_GATEWAY_URL")
                .unwrap_or_else(|| "http://localhost:5055".into()),
            ibkr_gateway_path: get_nonempty("IBKR_GATEWAY_PATH"),
            twilio_account_sid: get_nonempty("TWILIO_ACCOUNT_SID"),
            twilio_auth_token: get_nonempty("TWILIO_AUTH_TOKEN"),
            twilio_from_number: get_nonempty("TWILIO_FROM_NUMBER"),
            twilio_validate_signature: get("TWILIO_VALIDATE_SIGNATURE").as_deref() != Some("0"),
            twilio_webhook_base: get_nonempty("TWILIO_WEBHOOK_BASE"),
        }
    }

    pub fn twilio_configured(&self) -> bool {
        self.twilio_account_sid.is_some()
            && self.twilio_auth_token.is_some()
            && self.twilio_from_number.is_some()
    }
}
