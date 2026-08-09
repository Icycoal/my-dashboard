pub mod codec;
pub mod rows;

use std::str::FromStr;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;
use uuid::Uuid;

use codec::{now_epoch, uuid_to_db};

pub async fn init_pool(path: &str) -> anyhow::Result<SqlitePool> {
    // foreign_keys must be ON for every connection: workout/food-log deletes
    // rely on ON DELETE CASCADE. Journal mode is left at SQLite's default
    // (DELETE) to keep the file byte-compatible with what Fluent wrote.
    let options = SqliteConnectOptions::from_str(&format!("sqlite://{path}"))?
        .create_if_missing(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new().max_connections(5).connect_with(options).await?;
    Ok(pool)
}

/// Fresh-database bootstrap, replacing Vapor's `autoMigrate()`. Only fires
/// when `_fluent_migrations` is absent (i.e. a brand-new DB file); existing
/// databases are never touched. The DDL is the verbatim `.schema` of the
/// production DB, and the migration rows are inserted so a rollback to the
/// Swift backend would find a fully-migrated database.
pub async fn bootstrap(pool: &SqlitePool) -> anyhow::Result<()> {
    let existing: Option<(String,)> = sqlx::query_as(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_fluent_migrations'",
    )
    .fetch_optional(pool)
    .await?;
    if existing.is_some() {
        return Ok(());
    }

    tracing::info!("Fresh database — creating schema");
    let mut tx = pool.begin().await?;
    for stmt in include_str!("schema.sql").split(';') {
        let stmt = stmt.trim();
        if !stmt.is_empty() {
            sqlx::query(stmt).execute(&mut *tx).await?;
        }
    }

    // (name, batch) in Fluent's original apply order.
    let migrations = [
        ("App.CreateUser", 1),
        ("App.CreateWeightEntry", 1),
        ("App.CreateWorkout", 1),
        ("App.CreateExercise", 1),
        ("App.CreateExerciseSet", 1),
        ("App.CreateFoodLog", 1),
        ("App.CreateFoodItem", 1),
        ("App.CreateSMSMessage", 1),
        ("App.CreateFinanceState", 2),
        ("App.CreatePlaidItem", 3),
        ("App.CreateFinanceTransaction", 4),
    ];
    let now = now_epoch();
    for (name, batch) in migrations {
        sqlx::query(
            "INSERT INTO _fluent_migrations (id, name, batch, created_at, updated_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(uuid_to_db(&Uuid::new_v4()))
        .bind(name)
        .bind(batch)
        .bind(now)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
