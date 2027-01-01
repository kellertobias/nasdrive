use crate::config::AppConfig;
use crate::fs::file_jobs::FileJobStore;
use crate::fs::preview::MediaPreviewService;
use crate::fs::search::SearchService;
use crate::sftp::sessions::SftpSessionRegistry;
use crate::shares::access::ShareRateLimiter;
use crate::thumb::cache::ThumbnailCache;
use sqlx::AnyPool;
use std::sync::Arc;
use time::OffsetDateTime;
use webauthn_rs::prelude::Webauthn;

/// Shared application state available to all handlers via axum's State extractor.
#[derive(Clone)]
pub struct AppState {
    pub picture_scans: crate::api::photos::Scans,
    pub device_grants: crate::api::device::Grants,
    pub config: Arc<AppConfig>,
    pub pool: AnyPool,
    pub rate_limiter: ShareRateLimiter,
    pub thumb_cache: Option<ThumbnailCache>,
    pub media_preview: MediaPreviewService,
    pub file_jobs: FileJobStore,
    pub search: SearchService,
    pub webauthn: Option<Arc<Webauthn>>,
    pub sftp_sessions: SftpSessionRegistry,
    pub started_at: String,
    /// In-memory WebDAV lock table (class 2 advisory locks).
    pub webdav_locks: crate::webdav::LockTable,
}

impl AppState {
    pub fn new(config: AppConfig, pool: AnyPool) -> anyhow::Result<Self> {
        let webauthn = crate::auth::local::build_webauthn(&config)?.map(Arc::new);
        let config = Arc::new(config);
        let thumb_cache = if config.no_server_side_execution {
            None
        } else {
            Some(ThumbnailCache::new(
                config.thumbnail_cache_dir.clone(),
                config.thumbnail_max_concurrent_generations,
            ))
        };

        Ok(Self {
            picture_scans: Default::default(),
            device_grants: Default::default(),
            media_preview: MediaPreviewService::new(config.media_preview_max_concurrent_transcodes),
            search: SearchService::new(config.clone()),
            config,
            pool: pool.clone(),
            rate_limiter: ShareRateLimiter::new(),
            thumb_cache,
            file_jobs: FileJobStore::new(pool.clone()),
            webauthn,
            sftp_sessions: SftpSessionRegistry::new(),
            started_at: format_started_at(OffsetDateTime::now_utc())?,
            webdav_locks: crate::webdav::LockTable::default(),
        })
    }
}

pub fn now_ms() -> i64 {
    OffsetDateTime::now_utc()
        .unix_timestamp_nanos()
        .div_euclid(1_000_000) as i64
}

fn format_started_at(started_at: OffsetDateTime) -> Result<String, time::error::Format> {
    use time::macros::format_description;

    // Preserve the timestamp format exposed by /api/me.
    let format = match started_at.nanosecond() {
        0 => format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]+00:00"),
        ns if ns % 1_000_000 == 0 => {
            format_description!(
                "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]+00:00"
            )
        }
        ns if ns % 1_000 == 0 => {
            format_description!(
                "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:6]+00:00"
            )
        }
        _ => format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:9]+00:00"
        ),
    };
    started_at.format(format)
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn started_at_preserves_utc_offset_and_fraction_precision() {
        let start = datetime!(2026-12-01 10:11:12 UTC);
        for (nanos, expected) in [
            (0, "2026-12-01T10:11:12+00:00"),
            (120_000_000, "2026-12-01T10:11:12.120+00:00"),
            (123_450_000, "2026-12-01T10:11:12.123450+00:00"),
            (123_456_780, "2026-12-01T10:11:12.123456780+00:00"),
        ] {
            let at = start.replace_nanosecond(nanos).unwrap();
            assert_eq!(format_started_at(at).unwrap(), expected);
        }
    }
}
