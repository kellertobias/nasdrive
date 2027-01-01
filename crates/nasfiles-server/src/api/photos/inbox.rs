//! Non-destructive intake for the selected picture library. Only the reserved
//! directory is scanned. Arbitrary saved source folders remain opt-in imports.
use super::*;
use crate::{
    api::s3::auth::load_user,
    fs::search::{root_hdd_pool, spinning_hdd_pools},
};
use std::{
    collections::{HashMap, HashSet},
    fs::Metadata,
    time::{Duration, SystemTime},
};
use tokio::{sync::Notify, time::sleep};

const FOLDER: &str = "_import";
static RECONFIGURE: Notify = Notify::const_new();

pub(super) fn policy_changed() {
    RECONFIGURE.notify_one();
}

async fn ensure_directory(path: &FsPath) -> Result<(), Status> {
    match directory(path, false).await {
        Err(Status::NOT_FOUND) => directory(path, true).await,
        result => result,
    }
}

pub(super) async fn ensure(
    state: &AppState,
    user: &AuthUser,
    root: &str,
    mode: &str,
) -> Result<PathBuf, Status> {
    let mut base = writable(state, user, root)?;
    // Never manufacture a missing shared mount, or traverse a symlink.
    directory(&base, false).await?;
    if mode == "personal" {
        base.push("Pictures");
        ensure_directory(&base).await?;
    }
    base.push(FOLDER);
    ensure_directory(&base).await?;
    fs::canonicalize(base).await.map_err(internal)
}

fn supported(name: &str) -> bool {
    if name.starts_with('.') || name.contains(['/', '\\']) || name.chars().any(char::is_control) {
        return false;
    }
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    kind::raw_type(ext).is_some()
        || matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg"
                | "jpeg"
                | "png"
                | "heic"
                | "heif"
                | "avif"
                | "webp"
                | "bmp"
                | "tif"
                | "tiff"
                | "gif"
                | "mp4"
                | "mov"
        )
}

fn stamp(meta: &Metadata) -> Option<String> {
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A hard link can refer to an unrelated file outside the inbox.
        if meta.nlink() != 1 {
            return None;
        }
        Some(format!(
            "{}:{}:{}:{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec()
        ))
    }
    #[cfg(not(unix))]
    Some(format!("{}:{:?}", meta.len(), meta.modified().ok()?))
}

pub(super) struct Pending {
    pub name: String,
    pub mode: &'static str,
    path: PathBuf,
    stamp: String,
}

impl Pending {
    pub(super) async fn open(&self) -> Result<(fs::File, SystemTime), Status> {
        if fs::canonicalize(&self.path).await.ok().as_ref() != Some(&self.path) {
            return Err(Status::CONFLICT);
        }
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        let file = options
            .open(&self.path)
            .await
            .map_err(|_| Status::CONFLICT)?;
        let meta = file.metadata().await.map_err(internal)?;
        if stamp(&meta).as_ref() != Some(&self.stamp) {
            return Err(Status::CONFLICT);
        }
        Ok((file, meta.modified().map_err(internal)?))
    }

    // Re-check the active selection, permissions and source after staging the
    // bytes. A slow copy, replacement, or policy change must not publish them.
    pub(super) async fn verify(
        &self,
        state: &AppState,
        user: &AuthUser,
        root: &str,
    ) -> Result<(), Status> {
        let fresh = load_user(&state.pool, &state.config, &user.user_id)
            .await
            .map_err(|_| Status::FORBIDDEN)?;
        let policy = policy::configured(&state.pool).await?;
        if policy::mode(policy.as_deref()) != self.mode
            || !selected(state, &fresh.user_id, root, policy.as_deref()).await?
            || ensure(state, &fresh, root, self.mode)
                .await?
                .join(&self.name)
                != self.path
            || fs::symlink_metadata(&self.path)
                .await
                .ok()
                .as_ref()
                .and_then(stamp)
                .as_ref()
                != Some(&self.stamp)
        {
            return Err(Status::CONFLICT);
        }
        Ok(())
    }

    pub(super) async fn record(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Any>,
        owner: &str,
        root: &str,
    ) -> Result<(), Status> {
        sqlx::query("INSERT INTO picture_inbox (owner_id,root_key,source_name,file_stamp) VALUES ($1,$2,$3,$4)
            ON CONFLICT(owner_id,root_key,source_name) DO UPDATE SET file_stamp=excluded.file_stamp")
            .bind(owner).bind(root).bind(&self.name).bind(&self.stamp)
            .execute(&mut **tx).await.map_err(internal)?;
        Ok(())
    }
}

async fn selected(
    state: &AppState,
    id: &str,
    root: &str,
    policy: Option<&str>,
) -> Result<bool, Status> {
    if let Some(key) = policy {
        return Ok(key == root);
    }
    let selected: Option<String> =
        sqlx::query_scalar("SELECT root_key FROM photo_settings WHERE owner_id=$1")
            .bind(id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal)?;
    Ok(selected.as_deref() == Some(root))
}

async fn targets(state: &AppState, policy: Option<&str>) -> Result<Vec<(String, String)>, Status> {
    match policy {
        Some("") => Ok(vec![]),
        Some("~") => sqlx::query_as("SELECT id, '~' FROM users WHERE has_home")
            .fetch_all(&state.pool)
            .await
            .map_err(internal),
        Some(root) => {
            sqlx::query_as("SELECT owner_id,root_key FROM picture_catalogues WHERE root_key=$1")
                .bind(root)
                .fetch_all(&state.pool)
                .await
                .map_err(internal)
        }
        None => sqlx::query_as("SELECT owner_id,root_key FROM photo_settings")
            .fetch_all(&state.pool)
            .await
            .map_err(internal),
    }
}

fn hdd<'a>(state: &'a AppState, root: &str) -> Option<&'a str> {
    let config = &state.config;
    let path = if root == "~" {
        config.home_folder_root.as_ref()
    } else {
        config.common_folders.get(root)
    }?;
    root_hdd_pool(path, &config.search_hdd_pools)
}

fn awake(state: &AppState) -> HashSet<String> {
    let config = &state.config;
    let Some(path) = config.search_disk_state_file.as_deref() else {
        return HashSet::new();
    };
    spinning_hdd_pools(Some(path), &config.search_hdd_pools)
}

async fn scan(state: &AppState, id: &str, root: &str, mode: &'static str) -> Result<(), Status> {
    let user = load_user(&state.pool, &state.config, id)
        .await
        .map_err(|_| Status::FORBIDDEN)?;
    let dir = ensure(state, &user, root, mode).await?;
    let owner = policy::catalogue(&state.pool, id, root).await?;
    let mut entries = fs::read_dir(&dir).await.map_err(internal)?;
    let mut pending = Vec::new();
    let mut known = None;
    while let Some(entry) = entries.next_entry().await.map_err(internal)? {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !supported(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        let Some(stamp) = stamp(&meta) else { continue };
        if known.is_none() {
            let receipts = sqlx::query_as::<_, (String, String)>(
                "SELECT source_name,file_stamp FROM picture_inbox WHERE owner_id=$1 AND root_key=$2",
            )
            .bind(&owner)
            .bind(root)
            .fetch_all(&state.pool)
            .await
            .map_err(internal)?;
            known = Some(receipts.into_iter().collect::<HashMap<_, _>>());
        }
        if known.as_ref().and_then(|k| k.get(&name)) == Some(&stamp) {
            continue;
        }
        pending.push(Pending {
            name,
            path: entry.path(),
            stamp,
            mode,
        });
    }
    if pending.is_empty() {
        return Ok(());
    }
    // All candidates share one quiet period. Ingest streams one file at a time
    // and checks this identity again both before reading and before publishing.
    sleep(Duration::from_secs(4)).await;
    for drop in pending {
        if hdd(state, root).is_some_and(|pool| !awake(state).contains(pool))
            || policy::configured(&state.pool)
                .await?
                .as_deref()
                .is_some_and(|key| key != root)
        {
            break;
        }
        match ingest::from_inbox(state, &user, root, &drop).await {
            Ok(()) => tracing::info!("Imported media from Pictures _import"),
            Err(Status::CONFLICT) => continue,
            Err(status) if status.is_client_error() && status != Status::FORBIDDEN => {
                // Leave rejected files in place. Retry on replacement or modification.
                let mut tx = state.pool.begin().await.map_err(internal)?;
                drop.record(&mut tx, &owner, root).await?;
                tx.commit().await.map_err(internal)?;
                tracing::warn!(%status, "Skipped unsupported or invalid Pictures _import item");
            }
            Err(status) => return Err(status),
        }
    }
    Ok(())
}

pub fn spawn_inbox(state: AppState) {
    tokio::spawn(async move {
        let mut previous = HashSet::new();
        loop {
            if let Err(status) = sweep(&state, &mut previous).await {
                tracing::warn!(%status, "Could not check Pictures inboxes");
            }
            tokio::select! {
                _ = sleep(Duration::from_secs(10)) => (),
                _ = RECONFIGURE.notified() => previous.clear(),
            }
        }
    });
}

async fn sweep(state: &AppState, previous: &mut HashSet<String>) -> Result<(), Status> {
    let policy = policy::configured(&state.pool).await?;
    let mode = policy::mode(policy.as_deref());
    let targets = targets(state, policy.as_deref()).await?;
    // Check telemetry before resolving a home or touching any share. Poll
    // SSDs normally but inspect an HDD only once per observed spin episode.
    let spinning = if targets.iter().any(|(_, r)| hdd(state, r).is_some()) {
        awake(state)
    } else {
        HashSet::new()
    };
    for (id, root) in targets {
        if hdd(state, &root).is_some_and(|pool| previous.contains(pool) || !spinning.contains(pool))
        {
            continue;
        }
        if let Err(status) = scan(state, &id, &root, mode).await {
            tracing::warn!(%status, "Could not scan Pictures _import");
        }
    }
    *previous = spinning;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn ignores_unsafe_and_changing_files() -> anyhow::Result<()> {
        assert!(supported("IMG_001.CR3") && supported("clip.MOV"));
        assert!(!supported(".incoming.png") && !supported("image.jpg.partial"));
        let temp = tempfile::tempdir()?;
        let path = temp.path().canonicalize()?.join("test.png");
        fs::write(&path, b"part").await?;
        let pending = Pending {
            name: "test.png".into(),
            path: path.clone(),
            mode: "shared",
            stamp: stamp(&fs::metadata(&path).await?).unwrap(),
        };
        assert!(pending.open().await.is_ok());
        fs::write(&path, b"complete").await?;
        assert!(matches!(pending.open().await, Err(Status::CONFLICT)));
        #[cfg(unix)]
        {
            fs::hard_link(&path, temp.path().join("link")).await?;
            assert!(stamp(&fs::metadata(&path).await?).is_none());
            fs::symlink(&path, temp.path().join("symbolic")).await?;
            assert!(stamp(&fs::symlink_metadata(temp.path().join("symbolic")).await?).is_none());
        }
        Ok(())
    }

    #[tokio::test]
    async fn imports_once_and_respects_disabled_policy() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let base = temp.path().join("photos");
        fs::create_dir(&base).await?;
        let pool = crate::db::create_pool(&format!(
            "sqlite://{}/test.db?mode=rwc",
            temp.path().display()
        ))
        .await?;
        crate::db::run_migrations(&pool).await?;
        let mut config = crate::config::test_config();
        config.common_folders.insert("media".into(), base.clone());
        config.no_server_side_execution = true;
        config.max_upload_request_size = 1_000_000;
        config.max_upload_file_size = 1_000_000;
        config.thumbnail_max_image_height = 4096;
        config.thumbnail_max_image_width = 4096;
        let state = AppState::new(config, pool)?;
        for sql in [
            r#"INSERT INTO users (id,external_id,username,display_name,created_at,last_login_at,folder_permissions_json)
             VALUES ('owner','owner','owner','Owner',0,0,'{"media":{"read":true,"write":true,"share":false}}')"#,
            "INSERT INTO picture_catalogues(root_key,owner_id) VALUES('media','owner')",
            "INSERT INTO picture_policy(singleton,root_key) VALUES(1,'media')",
        ] {
            sqlx::query(sql).execute(&state.pool).await?;
        }
        let mut previous = HashSet::new();
        sweep(&state, &mut previous).await.unwrap();
        let drop = base.join(FOLDER).join("photo.png");
        image::RgbImage::new(8, 8).save(&drop)?;
        fs::copy(&drop, base.join(FOLDER).join("copy.png")).await?;
        sweep(&state, &mut previous).await.unwrap();
        let files = sqlx::query_scalar::<_, String>("SELECT path FROM photo_library")
            .fetch_all(&state.pool)
            .await?;
        assert_eq!(files.len(), 1);
        assert_eq!(
            fs::read(base.join(&files[0])).await?,
            fs::read(&drop).await?
        );
        sqlx::query("UPDATE photo_library SET deleted_at=123")
            .execute(&state.pool)
            .await?;
        sweep(&state, &mut previous).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT deleted_at FROM photo_library")
                .fetch_one(&state.pool)
                .await?,
            123
        );
        sqlx::query("UPDATE picture_policy SET root_key=''")
            .execute(&state.pool)
            .await?;
        fs::rename(base.join(FOLDER), base.join("paused")).await?;
        sweep(&state, &mut previous).await.unwrap();
        assert!(!base.join(FOLDER).exists());
        Ok(())
    }
}
