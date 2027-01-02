use sqlx::AnyPool;
use sqlx::any::AnyPoolOptions;

/// Create a database pool from a URL. The scheme dispatches the driver:
/// - `sqlite://` → SQLite
/// - `postgres://` → PostgreSQL
pub async fn create_pool(db_url: &str) -> anyhow::Result<AnyPool> {
    // Install the drivers based on scheme
    if db_url.starts_with("sqlite://")
        || db_url.starts_with("sqlite:")
        || db_url.starts_with("postgres://")
        || db_url.starts_with("postgresql://")
    {
        sqlx::any::install_default_drivers();
    } else {
        anyhow::bail!("Unsupported DB_URL scheme. Must start with sqlite:// or postgres://");
    }

    let pool = AnyPoolOptions::new()
        .max_connections(20)
        .connect(db_url)
        .await
        .map_err(|e| anyhow::anyhow!("Failed to connect to database: {e}"))?;

    tracing::info!("Database pool created for {}", redact_db_url(db_url));

    Ok(pool)
}

/// Run migrations against the pool.
pub async fn run_migrations(pool: &AnyPool) -> anyhow::Result<()> {
    // We use raw SQL executed via sqlx rather than sqlx::migrate! macro
    // because sqlx::migrate! doesn't support AnyPool well.
    let migrations = [
        include_str!("../../../migrations/001_initial.sql"),
        include_str!("../../../migrations/002_add_oidc_tokens.sql"),
        include_str!("../../../migrations/003_sftp.sql"),
        include_str!("../../../migrations/004_local_auth.sql"),
        include_str!("../../../migrations/005_file_operations.sql"),
        include_str!("../../../migrations/006_login_attempts_ip_idx.sql"),
        include_str!("../../../migrations/007_totp_replay_protection.sql"),
        include_str!("../../../migrations/008_ip_blocklist.sql"),
        include_str!("../../../migrations/009_s3.sql"),
        include_str!("../../../migrations/010_share_revocation_reason.sql"),
        include_str!("../../../migrations/011_gallery_shares.sql"),
        include_str!("../../../migrations/012_share_display_token.sql"),
        include_str!("../../../migrations/013_photos.sql"),
        include_str!("../../../migrations/014_photo_settings.sql"),
        include_str!("../../../migrations/015_pictures.sql"),
        include_str!("../../../migrations/016_picture_policy.sql"),
        include_str!("../../../migrations/017_photo_screenshot.sql"),
        include_str!("../../../migrations/018_picture_filter.sql"),
        include_str!("../../../migrations/019_picture_inbox.sql"),
        include_str!("../../../migrations/020_picture_inbox_cleanup.sql"),
        include_str!("../../../migrations/021_picture_details.sql"),
        include_str!("../../../migrations/022_picture_types.sql"),
        include_str!("../../../migrations/023_picture_visibility.sql"),
    ];

    for migration_sql in migrations {
        for statement in migration_statements(migration_sql) {
            // Only statements from the migration files embedded above reach this query.
            let result = sqlx::query(sqlx::AssertSqlSafe(statement.as_str()))
                .execute(pool)
                .await;
            if let Err(e) = result {
                if is_idempotent_migration_error(&e) {
                    tracing::debug!("Migration statement already applied, continuing: {e}");
                } else {
                    anyhow::bail!("Migration failed for statement `{statement}`: {e}");
                }
            }
        }
    }

    tracing::info!("Database migrations applied");
    Ok(())
}

fn migration_statements(migration_sql: &str) -> Vec<String> {
    let without_line_comments = migration_sql
        .lines()
        .filter(|line| !line.trim().starts_with("--"))
        .collect::<Vec<_>>()
        .join("\n");

    without_line_comments
        .split(';')
        .map(str::trim)
        .filter(|statement| !statement.is_empty())
        .map(str::to_string)
        .collect()
}

fn is_idempotent_migration_error(error: &sqlx::Error) -> bool {
    let Some(db_error) = error.as_database_error() else {
        return false;
    };

    if let Some(code) = db_error.code().as_deref() {
        // PostgreSQL: duplicate_column, duplicate_table, duplicate_object.
        if matches!(code, "42701" | "42P07" | "42710") {
            return true;
        }
    }

    let message = db_error.message().to_ascii_lowercase();
    // SQLite duplicate ALTER TABLE columns and object creation errors.
    message.contains("duplicate column") || message.contains("already exists")
}

/// Redact credentials from a DB URL for logging.
fn redact_db_url(url: &str) -> String {
    if let Some(at_pos) = url.find('@')
        && let Some(scheme_end) = url.find("://")
    {
        return format!("{}://***@{}", &url[..scheme_end], &url[at_pos + 1..]);
    }
    // For SQLite URLs, no credentials to redact
    url.to_string()
}

#[cfg(test)]
mod tests {
    use super::migration_statements;

    #[test]
    fn ignores_semicolons_in_line_comments() {
        let statements = migration_statements(
            r#"
-- This comment contains a semicolon; the rest is still comment text.
CREATE TABLE IF NOT EXISTS permission_loss_grace (
    user_id TEXT NOT NULL,
    root_key TEXT NOT NULL,
    PRIMARY KEY (user_id, root_key)
);
"#,
        );

        assert_eq!(
            statements,
            vec![
                "CREATE TABLE IF NOT EXISTS permission_loss_grace (\n    user_id TEXT NOT NULL,\n    root_key TEXT NOT NULL,\n    PRIMARY KEY (user_id, root_key)\n)"
            ]
        );
    }
}
