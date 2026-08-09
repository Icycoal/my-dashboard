//! Conversions between Rust types and Fluent's SQLite storage encodings:
//! UUIDs as uppercase-hyphenated TEXT, dates as REAL Unix-epoch seconds.

use chrono::{DateTime, TimeZone, Utc};
use uuid::Uuid;

pub fn uuid_to_db(u: &Uuid) -> String {
    crate::serde_util::uuid_upper::to_string(u)
}

pub fn dt_to_epoch(dt: &DateTime<Utc>) -> f64 {
    dt.timestamp() as f64 + f64::from(dt.timestamp_subsec_nanos()) / 1_000_000_000.0
}

pub fn epoch_to_dt(secs: f64) -> DateTime<Utc> {
    let whole = secs.trunc() as i64;
    let nanos = ((secs - secs.trunc()) * 1_000_000_000.0).round() as u32;
    Utc.timestamp_opt(whole, nanos).single().unwrap_or_else(Utc::now)
}

pub fn epoch_to_dt_opt(secs: Option<f64>) -> Option<DateTime<Utc>> {
    secs.map(epoch_to_dt)
}

pub fn now_epoch() -> f64 {
    dt_to_epoch(&Utc::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_round_trips() {
        let f = 1776396217.689_f64;
        let dt = epoch_to_dt(f);
        let back = dt_to_epoch(&dt);
        assert!((back - f).abs() < 1e-6, "{back} != {f}");
    }

    #[test]
    fn uuid_db_encoding_is_uppercase() {
        let u = Uuid::parse_str("16420e32-4fc9-42c3-a7c6-e5378b60e556").unwrap();
        assert_eq!(uuid_to_db(&u), "16420E32-4FC9-42C3-A7C6-E5378B60E556");
    }
}
