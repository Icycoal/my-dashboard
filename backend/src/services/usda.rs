//! USDA FoodData Central client (port of USDAFoodService.swift).
//! API key from USDA_API_KEY, falling back to the rate-limited DEMO_KEY.

use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::state::AppState;

const BASE_URL: &str = "https://api.nal.usda.gov/fdc/v1";

#[derive(Deserialize)]
pub struct SearchResult {
    #[serde(default)]
    pub foods: Vec<FoodHit>,
}

#[derive(Deserialize)]
pub struct FoodHit {
    #[serde(rename = "fdcId")]
    pub fdc_id: i64,
    pub description: String,
    #[serde(rename = "brandOwner")]
    pub brand_owner: Option<String>,
    #[serde(rename = "foodNutrients")]
    pub food_nutrients: Option<Vec<Nutrient>>,
    #[serde(rename = "servingSize")]
    pub serving_size: Option<f64>,
    #[serde(rename = "servingSizeUnit")]
    pub serving_size_unit: Option<String>,
}

#[derive(Deserialize)]
pub struct Nutrient {
    #[serde(rename = "nutrientId")]
    pub nutrient_id: Option<i64>,
    pub value: Option<f64>,
}

/// Simplified per-item summary suitable for clients.
#[derive(Serialize)]
pub struct FoodSummary {
    #[serde(rename = "fdcId")]
    pub fdc_id: i64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(rename = "servingSize")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serving_size: Option<f64>,
    #[serde(rename = "servingUnit")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serving_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calories: Option<f64>,
    #[serde(rename = "proteinG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protein_g: Option<f64>,
    #[serde(rename = "carbsG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub carbs_g: Option<f64>,
    #[serde(rename = "fatG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fat_g: Option<f64>,
    #[serde(rename = "fiberG")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fiber_g: Option<f64>,
}

pub async fn search(state: &AppState, query: &str, page_size: i64) -> Result<SearchResult, ApiError> {
    let response = state
        .http
        .get(format!("{BASE_URL}/foods/search"))
        .query(&[
            ("query", query),
            ("pageSize", &page_size.to_string()),
            ("api_key", &state.config.usda_api_key),
        ])
        .send()
        .await?;
    if !response.status().is_success() {
        tracing::warn!("USDA search failed: {}", response.status());
        return Err(ApiError::bad_gateway("USDA API request failed"));
    }
    Ok(response.json().await?)
}

pub fn summarize(hit: FoodHit) -> FoodSummary {
    let nutrients = hit.food_nutrients.unwrap_or_default();
    // Nutrient IDs per USDA schema: 1008 kcal, 1003 protein, 1005 carbs,
    // 1004 total fat, 1079 fiber.
    let value = |id: i64| nutrients.iter().find(|n| n.nutrient_id == Some(id)).and_then(|n| n.value);
    FoodSummary {
        fdc_id: hit.fdc_id,
        name: hit.description,
        brand: hit.brand_owner,
        serving_size: hit.serving_size,
        serving_unit: hit.serving_size_unit,
        calories: value(1008),
        protein_g: value(1003),
        carbs_g: value(1005),
        fat_g: value(1004),
        fiber_g: value(1079),
    }
}
