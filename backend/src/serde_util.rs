//! Date (de)serialization matching Vapor's defaults: ISO8601 with whole
//! seconds and a trailing `Z` (`2026-07-07T14:03:21Z`). The iOS client's
//! `JSONDecoder.iso8601` rejects fractional seconds, so `SecondsFormat::Secs`
//! is load-bearing.

use chrono::{DateTime, SecondsFormat, Utc};

pub fn to_iso8601(dt: &DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Lenient parse used for query params and request bodies: accepts RFC3339
/// with or without fractional seconds.
pub fn parse_iso8601(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|dt| dt.with_timezone(&Utc))
}

pub mod iso8601 {
    use super::*;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(dt: &DateTime<Utc>, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&to_iso8601(dt))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<DateTime<Utc>, D::Error> {
        let raw = String::deserialize(d)?;
        parse_iso8601(&raw).ok_or_else(|| serde::de::Error::custom("invalid ISO8601 date"))
    }
}

pub mod iso8601_opt {
    use super::*;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(dt: &Option<DateTime<Utc>>, s: S) -> Result<S::Ok, S::Error> {
        match dt {
            Some(dt) => s.serialize_str(&to_iso8601(dt)),
            None => s.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<DateTime<Utc>>, D::Error> {
        let raw = Option::<String>::deserialize(d)?;
        match raw {
            Some(raw) => parse_iso8601(&raw)
                .map(Some)
                .ok_or_else(|| serde::de::Error::custom("invalid ISO8601 date")),
            None => Ok(None),
        }
    }
}

/// UUIDs serialize uppercase-hyphenated everywhere (JSON, JWT, DB), matching
/// Swift's `UUID.uuidString`.
pub mod uuid_upper {
    use serde::{Deserialize, Deserializer, Serializer};
    use uuid::Uuid;

    pub fn to_string(u: &Uuid) -> String {
        u.hyphenated().encode_upper(&mut Uuid::encode_buffer()).to_string()
    }

    pub fn serialize<S: Serializer>(u: &Uuid, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&to_string(u))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Uuid, D::Error> {
        let raw = String::deserialize(d)?;
        Uuid::parse_str(&raw).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn iso8601_has_no_fractional_seconds() {
        let dt = Utc.timestamp_opt(1776396217, 689_000_000).unwrap();
        let s = to_iso8601(&dt);
        assert!(!s.contains('.'), "fractional seconds break iOS decoding: {s}");
        assert!(s.ends_with('Z'));
        assert_eq!(s, "2026-04-17T03:23:37Z");
    }

    #[test]
    fn parse_accepts_fractional_and_whole_seconds() {
        assert!(parse_iso8601("2026-04-17T07:23:37Z").is_some());
        assert!(parse_iso8601("2026-04-17T07:23:37.689Z").is_some());
        assert!(parse_iso8601("garbage").is_none());
    }

    #[test]
    fn uuid_serializes_uppercase() {
        let u = uuid::Uuid::parse_str("77cc992b-d9cb-49a6-a735-5b38894ac2bc").unwrap();
        assert_eq!(uuid_upper::to_string(&u), "77CC992B-D9CB-49A6-A735-5B38894AC2BC");
    }
}
