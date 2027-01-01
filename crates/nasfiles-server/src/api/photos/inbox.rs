//! Only the reserved inbox is consumed. Explicit share imports remain copies.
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

mod complete;
mod idle;
pub(super) mod jobs;
pub(super) mod lease;
const SCAN_INTERVAL: Duration = Duration::from_secs(15 * 60);
#[cfg(not(test))]
const SETTLE: Duration = Duration::from_secs(60);
#[cfg(test)]
const SETTLE: Duration = Duration::from_millis(100);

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
                | "m4v"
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

// Keep cleanup relative to the verified parent. Replacing a subfolder
// with a symlink after the path check must never redirect an unlink.
#[cfg(unix)]
fn unlink_verified(source: &FsPath, expected: &str, lease: &lease::Lease) -> Result<(), Status> {
    use std::{
        ffi::CString,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::{ffi::OsStrExt, fs::OpenOptionsExt},
        },
    };
    let parent = source.parent().ok_or(Status::CONFLICT)?;
    let dir = std::fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(parent)
        .map_err(|_| Status::CONFLICT)?;
    let name =
        CString::new(source.file_name().ok_or(Status::CONFLICT)?.as_bytes()).map_err(internal)?;
    // SAFETY: name is a single NUL-terminated component. Both the directory
    // and the source lease stay alive through the final unlinkat call.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(Status::CONFLICT);
    }
    // SAFETY: openat returned a new descriptor owned by this scope.
    let file = unsafe { std::fs::File::from_raw_fd(fd) };
    if stamp(&file.metadata().map_err(internal)?).as_deref() != Some(expected)
        || std::fs::canonicalize(source).ok().as_deref() != Some(source)
    {
        return Err(Status::CONFLICT);
    }
    lease.check()?;
    // SAFETY: the name and parent descriptor are still valid, as above.
    if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) } != 0 {
        return Err(internal(std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(unix))]
fn unlink_verified(source: &FsPath, _: &str, lease: &lease::Lease) -> Result<(), Status> {
    lease.check()?;
    std::fs::remove_file(source).map_err(internal)
}

pub(super) struct Pending {
    // Relative to _import. Only the leaf is the picture’s display name.
    name: String,
    pub mode: &'static str,
    path: PathBuf,
    stamp: String,
}

impl Pending {
    pub(super) fn filename(&self) -> Result<String, Status> {
        self.path
            .file_name()
            .and_then(|v| v.to_str())
            .map(str::to_owned)
            .ok_or(Status::CONFLICT)
    }

    pub(super) async fn ready(&self) -> Result<(fs::File, SystemTime, lease::Lease, bool), Status> {
        let (file, modified) = self.open().await?;
        let lease = lease::Lease::acquire(&file).await?;
        let handle = file.into_std().await;
        let verify_movie = tokio::task::spawn_blocking(move || complete::check(handle))
            .await
            .map_err(internal)??;
        // Reopen at byte zero, and re-check the identity observed at discovery.
        let (file, _) = self.open().await?;
        lease.check()?;
        Ok((file, modified, lease, verify_movie))
    }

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
            || fs::canonicalize(&self.path).await.ok().as_ref() != Some(&self.path)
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
        imported_path: Option<&str>,
    ) -> Result<(), Status> {
        sqlx::query(
            "INSERT INTO picture_inbox (owner_id,root_key,source_name,file_stamp,imported_path)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT(owner_id,root_key,source_name) DO UPDATE SET
            file_stamp=excluded.file_stamp, imported_path=excluded.imported_path",
        )
        .bind(owner)
        .bind(root)
        .bind(&self.name)
        .bind(if imported_path.is_none() {
            format!("rejected-v2:{}", self.stamp)
        } else {
            self.stamp.clone()
        })
        .bind(imported_path)
        .execute(&mut **tx)
        .await
        .map_err(internal)?;
        Ok(())
    }

    async fn committed_copy(
        &self,
        state: &AppState,
        owner: &str,
        root: &str,
    ) -> Result<Option<(String, String)>, Status> {
        sqlx::query_as(
            "SELECT p.path,p.checksum FROM picture_inbox i JOIN photo_library p
             ON p.owner_id=i.owner_id AND p.root_key=i.root_key AND p.path=i.imported_path
             WHERE i.owner_id=$1 AND i.root_key=$2 AND i.source_name=$3 AND i.file_stamp=$4
             AND p.deleted_at=0",
        )
        .bind(owner)
        .bind(root)
        .bind(&self.name)
        .bind(&self.stamp)
        .fetch_optional(&state.pool)
        .await
        .map_err(internal)
    }

    // A restart or a failed unlink can leave both copies. Only retire the
    // exact source whose successful receipt committed with this active entry.
    async fn cleanup(&self, state: &AppState, user: &AuthUser, root: &str) -> Result<bool, Status> {
        self.verify(state, user, root).await?;
        let owner = policy::catalogue(&state.pool, &user.user_id, root).await?;
        let Some((path, checksum)) = self.committed_copy(state, &owner, root).await? else {
            // Never undo a deletion or consume a failed or legacy receipt.
            return Ok(false);
        };
        let base = fs::canonicalize(writable(state, user, root)?)
            .await
            .map_err(internal)?;
        let dest = original(&base, &path).await?;
        let (source, _) = self.open().await?;
        let lease = lease::Lease::acquire(&source).await?;
        let limit = source.metadata().await.map_err(internal)?.len();
        let copy = fs::File::open(&dest).await.map_err(internal)?;
        let identity = stamp(&copy.metadata().await.map_err(internal)?).ok_or(Status::CONFLICT)?;
        if ingest::hash_open(source, limit).await? != checksum
            || ingest::hash_open(copy.try_clone().await.map_err(internal)?, limit).await?
                != checksum
        {
            return Err(Status::CONFLICT);
        }
        copy.sync_all().await.map_err(internal)?;
        #[cfg(unix)]
        fs::File::open(dest.parent().ok_or(Status::CONFLICT)?)
            .await
            .map_err(internal)?
            .sync_all()
            .await
            .map_err(internal)?;

        // Keep the catalogue responsive while hashing large videos. Recheck
        // the transaction and permissions under the lock before unlinking.
        let _lock = guard(&owner, root).await;
        if self.committed_copy(state, &owner, root).await? != Some((path, checksum)) {
            return Err(Status::CONFLICT);
        }
        self.verify(state, user, root).await?;
        let source = self.path.clone();
        let expected = self.stamp.clone();
        tokio::task::spawn_blocking(move || {
            for (file, id) in [(&dest, &identity), (&source, &expected)] {
                if std::fs::canonicalize(file).ok().as_ref() != Some(file)
                    || std::fs::symlink_metadata(file)
                        .ok()
                        .as_ref()
                        .and_then(stamp)
                        .as_ref()
                        != Some(id)
                {
                    return Err(Status::CONFLICT);
                }
            }
            unlink_verified(&source, &expected, &lease)
        })
        .await
        .map_err(internal)??;
        sqlx::query("DELETE FROM picture_inbox WHERE owner_id=$1 AND root_key=$2 AND source_name=$3 AND file_stamp=$4")
            .bind(owner).bind(root).bind(&self.name).bind(&self.stamp)
            .execute(&state.pool).await.map_err(internal)?;
        Ok(true)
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

fn candidates(
    dir: PathBuf,
    mode: &'static str,
    mut found: impl FnMut(usize),
) -> Result<Vec<Pending>, Status> {
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(unix)]
    let device = fs::symlink_metadata(&dir).map_err(internal)?.dev();
    let mut folders = vec![dir.clone()];
    let mut pending = Vec::new();
    #[cfg(unix)]
    let mut visited = HashSet::new();
    while let Some(folder) = folders.pop() {
        if fs::canonicalize(&folder).ok().as_ref() != Some(&folder) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&folder) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        #[cfg(unix)]
        if meta.dev() != device || !visited.insert(meta.ino()) {
            continue;
        }
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(internal(error)),
        };
        for entry in entries {
            let entry = entry.map_err(internal)?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.')
                || name.contains(['/', '\\'])
                || name.chars().any(char::is_control)
            {
                continue;
            }
            // DirEntry::metadata never follows a symlink.
            let Ok(meta) = entry.metadata() else { continue };
            #[cfg(unix)]
            if meta.dev() != device {
                continue;
            }
            let path = entry.path();
            if meta.is_dir() {
                folders.push(path);
                continue;
            }
            if !supported(&name) {
                continue;
            }
            let Some(stamp) = stamp(&meta) else { continue };
            let relative = path
                .strip_prefix(&dir)
                .map_err(internal)?
                .to_str()
                .ok_or(Status::BAD_REQUEST)?
                .to_owned();
            pending.push(Pending {
                name: relative,
                path,
                stamp,
                mode,
            });
            if pending.len().is_multiple_of(256) {
                found(pending.len());
            }
        }
    }
    Ok(pending)
}

async fn scan(
    state: &AppState,
    id: &str,
    root: &str,
    mode: &'static str,
    progress: &mut jobs::Progress,
    update: impl Fn(&jobs::Progress) + Send + Clone + 'static,
) -> Result<(), Status> {
    if hdd(state, root).is_some_and(|pool| !awake(state).contains(pool)) {
        return Err(Status::LOCKED);
    }
    let user = load_user(&state.pool, &state.config, id)
        .await
        .map_err(|_| Status::FORBIDDEN)?;
    let policy = policy::configured(&state.pool).await?;
    if policy::mode(policy.as_deref()) != mode
        || !selected(state, id, root, policy.as_deref()).await?
    {
        return Err(Status::FORBIDDEN);
    }
    let dir = ensure(state, &user, root, mode).await?;
    let owner = policy::catalogue(&state.pool, id, root).await?;
    update(progress);
    let mut discovery = progress.clone();
    let publish = update.clone();
    let pending = tokio::task::spawn_blocking(move || {
        candidates(dir, mode, |found| {
            discovery.total = found;
            publish(&discovery);
        })
    })
    .await
    .map_err(internal)??;
    if pending.is_empty() {
        return Ok(());
    }
    let receipts = sqlx::query_as::<_, (String, String, Option<String>)>(
        "SELECT source_name,file_stamp,imported_path FROM picture_inbox WHERE owner_id=$1 AND root_key=$2",
    ).bind(&owner).bind(root).fetch_all(&state.pool).await.map_err(internal)?;
    let known: HashMap<_, _> = receipts
        .into_iter()
        .map(|(name, stamp, path)| (name, (stamp, path)))
        .collect();
    let pending: Vec<_> = pending
        .into_iter()
        .filter_map(|drop| {
            let cleanup_only = match known.get(&drop.name) {
                Some((prior, None))
                    if prior.strip_prefix("rejected-v2:") == Some(drop.stamp.as_str()) =>
                {
                    progress.failed += 1;
                    return None;
                }
                Some((prior, Some(_))) if prior == &drop.stamp => true,
                _ => false,
            };
            Some((drop, cleanup_only))
        })
        .collect();
    progress.total = pending.len() + progress.failed;
    progress.phase = "checking";
    progress.check_until = Some(std::time::Instant::now() + SETTLE);
    update(progress);
    if pending.is_empty() {
        return Ok(());
    }
    // One settling interval per snapshot, never one per file. A manual
    // request only changes when we start, not these safety checks.
    sleep(SETTLE).await;
    progress.check_until = None;
    progress.phase = "importing";
    progress.started = Some((std::time::Instant::now(), progress.failed));
    update(progress);
    for (drop, cleanup_only) in pending {
        if hdd(state, root).is_some_and(|pool| !awake(state).contains(pool)) {
            return Err(Status::LOCKED);
        }
        if policy::configured(&state.pool)
            .await?
            .as_deref()
            .is_some_and(|key| key != root)
        {
            return Err(Status::FORBIDDEN);
        }
        if !cleanup_only {
            match ingest::from_inbox(state, &user, root, &drop).await {
                Ok(()) => tracing::info!("Imported media from Pictures _import"),
                Err(Status::CONFLICT) => {
                    progress.deferred += 1;
                    update(progress);
                    continue;
                }
                Err(status) if status.is_client_error() && status != Status::FORBIDDEN => {
                    // Leave rejected files in place. Retry on replacement or modification.
                    let mut tx = state.pool.begin().await.map_err(internal)?;
                    drop.record(&mut tx, &owner, root, None).await?;
                    tx.commit().await.map_err(internal)?;
                    tracing::warn!(%status, "Skipped unsupported or invalid Pictures _import item");
                    progress.failed += 1;
                    update(progress);
                    continue;
                }
                Err(status) => return Err(status),
            }
        }
        // Never classify cleanup failures as import failures or re-ingest.
        match drop.cleanup(state, &user, root).await {
            Ok(true) => progress.imported += 1,
            Ok(false) => progress.retained += 1,
            Err(status) => {
                progress.retained += 1;
                tracing::warn!(%status, "Kept Pictures _import source after cleanup check");
            }
        }
        update(progress);
    }
    Ok(())
}

pub fn spawn_inbox(state: AppState) {
    if analysis::available(&state) {
        tokio::spawn(idle::run(state.clone()));
    }
    tokio::spawn(async move {
        let mut previous = HashSet::new();
        // Create missing inboxes on startup/settings changes, but never
        // interpret a restart as permission to skip the normal interval.
        if let Err(status) = visit(&state, &mut previous, false).await {
            tracing::warn!(%status, "Could not prepare Pictures inboxes");
        }
        loop {
            let import = tokio::select! {
                _ = sleep(SCAN_INTERVAL) => true,
                _ = RECONFIGURE.notified() => { previous.clear(); false },
            };
            if let Err(status) = visit(&state, &mut previous, import).await {
                tracing::warn!(%status, "Could not check Pictures inboxes");
            }
        }
    });
}

async fn visit(
    state: &AppState,
    previous: &mut HashSet<String>,
    import: bool,
) -> Result<(), Status> {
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
        if !import {
            if let Ok(user) = load_user(&state.pool, &state.config, &id).await
                && let Err(status) = ensure(state, &user, &root, mode).await
            {
                tracing::warn!(%status, "Could not prepare Pictures inbox");
            }
            continue;
        }
        if let Err(status) = jobs::scheduled(state, &id, &root, mode).await {
            tracing::warn!(%status, "Could not scan Pictures _import");
        }
    }
    if import {
        *previous = spinning;
    }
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

    #[cfg(unix)]
    #[tokio::test]
    async fn recursive_inbox_keeps_receipts_distinct_and_blocks_replaced_parents()
    -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?.join(FOLDER);
        for folder in ["a", "b/deep", ".partial/skip", "a/.partial"] {
            fs::create_dir_all(root.join(folder)).await?;
            fs::write(root.join(folder).join("IMG.png"), b"example").await?;
        }
        fs::symlink(&root, root.join("loop")).await?;
        fs::symlink(temp.path(), root.join("link")).await?;
        let mut files = candidates(root.clone(), "shared", |_| {}).unwrap();
        files.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].name, "a/IMG.png");
        assert_eq!(files[1].name, "b/deep/IMG.png");
        assert_eq!(files[1].filename().unwrap(), "IMG.png");
        let moved = temp.path().join("outside");
        fs::rename(root.join("a"), &moved).await?;
        fs::symlink(&moved, root.join("a")).await?;
        assert!(matches!(files[0].open().await, Err(Status::CONFLICT)));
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
        visit(&state, &mut previous, true).await.unwrap();
        let drop = base.join(FOLDER).join("photo.png");
        image::RgbImage::new(8, 8).save(&drop)?;
        let bytes = fs::read(&drop).await?;
        let invalid = base.join(FOLDER).join("bad.jpg");
        fs::write(&invalid, b"not an image").await?;
        fs::copy(&drop, base.join(FOLDER).join("copy.png")).await?;
        let nested = base.join(FOLDER).join("camera/roll");
        fs::create_dir_all(&nested).await?;
        fs::copy(&drop, nested.join("bad.jpg")).await?;
        visit(&state, &mut previous, false).await.unwrap();
        assert!(drop.exists());
        visit(&state, &mut previous, true).await.unwrap();
        assert!(!nested.join("bad.jpg").exists());
        assert!(nested.is_dir());
        let files = sqlx::query_scalar::<_, String>("SELECT path FROM photo_library")
            .fetch_all(&state.pool)
            .await?;
        assert_eq!(files.len(), 1);
        let dest = base.join(&files[0]);
        assert_eq!(fs::read(&dest).await?, bytes);
        assert!(!drop.exists() && !base.join(FOLDER).join("copy.png").exists());
        assert_eq!(fs::read(&invalid).await?, b"not an image");

        // Simulate interruption after committing a successful duplicate.
        fs::write(&drop, &bytes).await?;
        let user = load_user(&state.pool, &state.config, "owner")
            .await
            .unwrap();
        let pending = Pending {
            name: "photo.png".into(),
            mode: "shared",
            path: drop.canonicalize()?,
            stamp: stamp(&fs::metadata(&drop).await?).unwrap(),
        };
        ingest::from_inbox(&state, &user, "media", &pending)
            .await
            .unwrap();
        fs::write(&dest, b"corrupt").await?;
        assert!(pending.cleanup(&state, &user, "media").await.is_err());
        assert_eq!(fs::read(&drop).await?, bytes);
        fs::write(&dest, &bytes).await?;
        sqlx::query("UPDATE photo_library SET deleted_at=123")
            .execute(&state.pool)
            .await?;
        visit(&state, &mut previous, true).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT deleted_at FROM photo_library")
                .fetch_one(&state.pool)
                .await?,
            123
        );
        assert_eq!(fs::read(&drop).await?, bytes);
        sqlx::query("UPDATE photo_library SET deleted_at=0")
            .execute(&state.pool)
            .await?;
        visit(&state, &mut previous, true).await.unwrap();
        assert!(!drop.exists());
        assert_eq!(fs::read(&dest).await?, bytes);
        assert_eq!(fs::read(&invalid).await?, b"not an image");
        fs::write(&drop, b"replacement").await?;
        assert!(pending.cleanup(&state, &user, "media").await.is_err());
        assert_eq!(fs::read(&drop).await?, b"replacement");
        sqlx::query("UPDATE picture_policy SET root_key=''")
            .execute(&state.pool)
            .await?;
        fs::rename(base.join(FOLDER), base.join("paused")).await?;
        visit(&state, &mut previous, true).await.unwrap();
        assert!(!base.join(FOLDER).exists());
        Ok(())
    }
}
