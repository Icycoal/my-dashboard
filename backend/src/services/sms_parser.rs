//! Classifies incoming SMS text into weight / food / workout / unknown.
//! Exact port of Swift's SMSParserService, with one deliberate divergence:
//! where Swift iterated unordered Sets/Dictionaries (exercise-name and
//! meal-keyword picks, noise-word stripping), this port iterates
//! longest-keyword-first so results are deterministic.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MealType {
    Breakfast,
    Lunch,
    Dinner,
    Snack,
}

impl MealType {
    pub fn infer(hour: u32) -> Self {
        match hour {
            5..=10 => MealType::Breakfast,
            11..=14 => MealType::Lunch,
            15..=16 => MealType::Snack,
            17..=21 => MealType::Dinner,
            _ => MealType::Snack,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            MealType::Breakfast => "breakfast",
            MealType::Lunch => "lunch",
            MealType::Dinner => "dinner",
            MealType::Snack => "snack",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Message {
    Weight { pounds: f64 },
    Food { description: String, meal_type: Option<MealType> },
    Workout {
        description: String,
        duration_minutes: Option<i64>,
        distance_miles: Option<f64>,
        exercise_name: Option<String>,
    },
    Unknown,
}

const WORKOUT_KEYWORDS: &[&str] = &[
    "ran", "run", "running", "walked", "walk", "walking", "gym", "workout",
    "lifted", "lift", "swim", "swam", "swimming", "bike", "biked", "cycled", "cycling",
    "pushups", "push-ups", "pullups", "pull-ups", "squats", "squat",
    "bench", "deadlift", "deadlifts", "yoga", "pilates",
    "hiked", "hike", "hiking", "exercise", "cardio", "rowed", "rowing",
];

const MEAL_KEYWORDS: &[(&str, MealType)] = &[
    ("breakfast", MealType::Breakfast),
    ("lunch", MealType::Lunch),
    ("dinner", MealType::Dinner),
    ("snack", MealType::Snack),
    ("snacked", MealType::Snack),
];

const FOOD_VERBS: &[&str] = &["ate", "had", "eating", "eat", "having"];

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid regex"))
}

pub fn classify(raw_text: &str) -> Message {
    let text = raw_text.trim();
    if text.is_empty() {
        return Message::Unknown;
    }
    let lower = text.to_lowercase();
    let tokens: HashSet<&str> =
        lower.split(|c: char| !c.is_alphanumeric()).filter(|t| !t.is_empty()).collect();

    // 1. WEIGHT — most constrained, check first
    if let Some(pounds) = parse_weight(&lower) {
        return Message::Weight { pounds };
    }

    // 2. WORKOUT — explicit activity keyword, duration, or distance
    static DURATION_HINT: OnceLock<Regex> = OnceLock::new();
    static DISTANCE_HINT: OnceLock<Regex> = OnceLock::new();
    if WORKOUT_KEYWORDS.iter().any(|k| tokens.contains(k))
        || re(&DURATION_HINT, r"\d+\s*(?:min|minutes|mins|hrs?|hours?)").is_match(&lower)
        || re(&DISTANCE_HINT, r"\d+(?:\.\d+)?\s*(?:miles?|mi|km)").is_match(&lower)
    {
        return parse_workout(&lower);
    }

    // 3. FOOD — explicit meal keyword or food verb
    if MEAL_KEYWORDS.iter().any(|(k, _)| tokens.contains(k))
        || FOOD_VERBS.iter().any(|v| tokens.contains(v))
    {
        return parse_food(&lower);
    }

    // 4. Default: any alphabetic content means food
    if lower.chars().any(|c| c.is_alphabetic()) {
        return parse_food(&lower);
    }

    Message::Unknown
}

fn parse_weight(text: &str) -> Option<f64> {
    // "185", "185.5", "185 lbs", "185.5 pounds", "weight 185", "wt 185"
    static WEIGHT: OnceLock<Regex> = OnceLock::new();
    let caps = re(
        &WEIGHT,
        r"(?i)^(?:weight\s+|wt\s+|w\s+)?(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)?\s*$",
    )
    .captures(text)?;
    let n: f64 = caps[1].parse().unwrap_or(0.0);
    // Reasonable human weight range — avoids mis-matching "30" as weight
    (50.0..=500.0).contains(&n).then_some(n)
}

fn parse_workout(text: &str) -> Message {
    static DURATION: OnceLock<Regex> = OnceLock::new();
    static DISTANCE: OnceLock<Regex> = OnceLock::new();

    let duration_minutes = re(&DURATION, r"(?i)(\d+)\s*(min|minutes|mins|hr|hrs|hour|hours)")
        .captures(text)
        .and_then(|c| {
            let n: i64 = c[1].parse().ok()?;
            Some(if c[2].starts_with('h') { n * 60 } else { n })
        });
    let distance_miles = re(&DISTANCE, r"(?i)(\d+(?:\.\d+)?)\s*(miles?|mi|km)")
        .captures(text)
        .and_then(|c| {
            let n: f64 = c[1].parse().ok()?;
            Some(if c[2].starts_with("km") { n * 0.621371 } else { n })
        });
    // Longest keyword first so "squats" wins over "squat".
    let exercise_name = keywords_longest_first()
        .iter()
        .find(|k| text.contains(*k))
        .map(|k| k.to_string());

    Message::Workout {
        description: text.to_string(),
        duration_minutes,
        distance_miles,
        exercise_name,
    }
}

fn keywords_longest_first() -> &'static Vec<&'static str> {
    static SORTED: OnceLock<Vec<&'static str>> = OnceLock::new();
    SORTED.get_or_init(|| {
        let mut v = WORKOUT_KEYWORDS.to_vec();
        v.sort_by_key(|k| std::cmp::Reverse(k.len()));
        v
    })
}

fn parse_food(text: &str) -> Message {
    let meal_type = MEAL_KEYWORDS
        .iter()
        .find(|(k, _)| text.contains(k))
        .map(|(_, t)| *t);

    // Strip meal/verb noise for a cleaner description; longest-first so
    // "snacked"/"eating" are removed whole rather than leaving suffixes.
    let mut desc = text.to_string();
    let mut noise: Vec<&str> =
        MEAL_KEYWORDS.iter().map(|(k, _)| *k).chain(FOOD_VERBS.iter().copied()).collect();
    noise.sort_by_key(|k| std::cmp::Reverse(k.len()));
    for keyword in noise {
        desc = desc.replace(keyword, "");
    }

    static STOPWORDS: OnceLock<Regex> = OnceLock::new();
    static SYMBOLS: OnceLock<Regex> = OnceLock::new();
    desc = re(&STOPWORDS, r"\b(for|a|an|some|of|the|with|and)\b")
        .replace_all(&desc, "")
        .into_owned();
    desc = re(&SYMBOLS, r"[^a-zA-Z0-9\s,]").replace_all(&desc, "").into_owned();
    desc = desc.split_whitespace().collect::<Vec<_>>().join(" ").trim().to_string();

    Message::Food {
        description: if desc.is_empty() { text.to_string() } else { desc },
        meal_type,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The 13 cases from Tests/AppTests/SMSParserTests.swift, ported verbatim.

    #[test]
    fn weight_plain_number() {
        assert_eq!(classify("185"), Message::Weight { pounds: 185.0 });
        assert_eq!(classify("185.5"), Message::Weight { pounds: 185.5 });
    }

    #[test]
    fn weight_with_units() {
        assert_eq!(classify("185 lbs"), Message::Weight { pounds: 185.0 });
        assert_eq!(classify("185.5 pounds"), Message::Weight { pounds: 185.5 });
        assert_eq!(classify("weight 172"), Message::Weight { pounds: 172.0 });
    }

    #[test]
    fn number_out_of_weight_range_is_not_weight() {
        assert!(!matches!(classify("30"), Message::Weight { .. }));
    }

    #[test]
    fn workout_ran() {
        match classify("ran 3 miles") {
            Message::Workout { duration_minutes, distance_miles, exercise_name, .. } => {
                assert!((distance_miles.unwrap() - 3.0).abs() < 0.01);
                assert_eq!(exercise_name.as_deref(), Some("ran"));
                assert_eq!(duration_minutes, None);
            }
            other => panic!("Expected workout, got {other:?}"),
        }
    }

    #[test]
    fn workout_duration() {
        match classify("30 min run") {
            Message::Workout { duration_minutes, .. } => assert_eq!(duration_minutes, Some(30)),
            other => panic!("Expected workout, got {other:?}"),
        }
    }

    #[test]
    fn workout_hours_converted_to_minutes() {
        match classify("did 2 hours of yoga") {
            Message::Workout { duration_minutes, .. } => assert_eq!(duration_minutes, Some(120)),
            other => panic!("Expected workout, got {other:?}"),
        }
    }

    #[test]
    fn workout_km() {
        match classify("biked 10 km") {
            Message::Workout { distance_miles, .. } => {
                assert!((distance_miles.unwrap() - 6.21).abs() < 0.1);
            }
            other => panic!("Expected workout, got {other:?}"),
        }
    }

    #[test]
    fn workout_gym() {
        assert!(matches!(classify("45 min gym session"), Message::Workout { .. }));
    }

    #[test]
    fn workout_squats() {
        match classify("5x5 squats at 225") {
            Message::Workout { exercise_name, .. } => {
                assert_eq!(exercise_name.as_deref(), Some("squats"));
            }
            other => panic!("Expected workout, got {other:?}"),
        }
    }

    #[test]
    fn food_meal_keyword() {
        match classify("breakfast: 2 eggs and toast") {
            Message::Food { meal_type, .. } => assert_eq!(meal_type, Some(MealType::Breakfast)),
            other => panic!("Expected food, got {other:?}"),
        }
    }

    #[test]
    fn food_ate_verb() {
        assert!(matches!(classify("ate a banana"), Message::Food { .. }));
    }

    #[test]
    fn food_lunch_in_sentence() {
        match classify("had chicken and rice for lunch") {
            Message::Food { meal_type, .. } => assert_eq!(meal_type, Some(MealType::Lunch)),
            other => panic!("Expected food, got {other:?}"),
        }
    }

    #[test]
    fn food_default_for_plain_description() {
        assert!(matches!(classify("grilled salmon"), Message::Food { .. }));
    }

    #[test]
    fn unknown_empty() {
        assert_eq!(classify(""), Message::Unknown);
        assert_eq!(classify("   "), Message::Unknown);
    }

    #[test]
    fn meal_time_inference() {
        assert_eq!(MealType::infer(7), MealType::Breakfast);
        assert_eq!(MealType::infer(12), MealType::Lunch);
        assert_eq!(MealType::infer(16), MealType::Snack);
        assert_eq!(MealType::infer(19), MealType::Dinner);
        assert_eq!(MealType::infer(23), MealType::Snack);
    }
}
