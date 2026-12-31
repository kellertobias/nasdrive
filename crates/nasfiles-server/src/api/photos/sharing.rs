//! Album shares are virtual, flat, read-only folders. No public path ever
//! resolves to the parent library or the directory containing private links.
use super::*;
use crate::{
    config::AppConfig,
    shares::{access::ShareAccessError as Error, model::Share},
};
use sqlx::AnyPool;
use tokio::sync::MutexGuard;

fn parent(config: &AppConfig, owner: &str, root: &str) -> PathBuf {
    config
        .data_dir
        .join("photo-albums")
        .join(digest(owner))
        .join(digest(root))
}
pub(super) fn kind(owner: &str) -> String {
    format!("album:{}", digest(owner))
}
pub async fn check_album(
    pool: &AnyPool,
    config: &AppConfig,
    user: &AuthUser,
    root: &str,
    name: &str,
) -> Result<(String, MutexGuard<'static, ()>), Status> {
    if !user.can_read(root) {
        return Err(Status::FORBIDDEN);
    }
    let owner = policy::catalogue(pool, &user.user_id, root).await?;
    let lock = guard(&owner, root).await;
    directory(&album(&parent(config, &owner, root), name)?, false).await?;
    Ok((kind(&owner), lock))
}

async fn context(
    pool: &AnyPool,
    config: &AppConfig,
    share: &Share,
) -> Result<(String, PathBuf, PathBuf, MutexGuard<'static, ()>), Error> {
    let root = &share.root_key;
    let owner = policy::catalogue(pool, &share.owner_user_id, root)
        .await
        .map_err(|_| Error::NotFound)?;
    if share.root_kind != kind(&owner) {
        return Err(Error::NotFound);
    }
    let lock = guard(&owner, root).await;
    let dir =
        album(&parent(config, &owner, root), &share.relative_path).map_err(|_| Error::NotFound)?;
    directory(&dir, false).await.map_err(|_| Error::NotFound)?;
    let base = if root == "~" {
        let name = sqlx::query_scalar::<_, String>("SELECT username FROM users WHERE id=$1")
            .bind(&share.owner_user_id)
            .fetch_one(pool)
            .await
            .map_err(|_| Error::NotFound)?;
        config
            .home_folder_root
            .as_ref()
            .ok_or(Error::NotFound)?
            .join(AuthUser::sanitize_username(&name))
    } else {
        config
            .common_folders
            .get(root)
            .ok_or(Error::NotFound)?
            .clone()
    };
    Ok((
        owner,
        dir,
        fs::canonicalize(base).await.map_err(|_| Error::NotFound)?,
        lock,
    ))
}

pub async fn album_file(
    pool: &AnyPool,
    config: &AppConfig,
    share: &Share,
    name: &str,
) -> Result<PathBuf, Error> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
        return Err(Error::NotFound);
    }
    let (owner, dir, base, _lock) = context(pool, config, share).await?;
    let target = fs::read_link(dir.join(name))
        .await
        .map_err(|_| Error::NotFound)?;
    let path = target
        .strip_prefix(&base)
        .ok()
        .and_then(FsPath::to_str)
        .ok_or(Error::NotFound)?;
    let live=sqlx::query_scalar::<_,String>("SELECT path FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3 AND deleted_at=0")
      .bind(owner).bind(&share.root_key).bind(path).fetch_one(pool).await.map_err(|_|Error::NotFound)?;
    original(&base, &live).await.map_err(|_| Error::NotFound)
}

pub async fn album_files(
    pool: &AnyPool,
    config: &AppConfig,
    share: &Share,
) -> Result<Vec<(String, PathBuf)>, Error> {
    let (owner, dir, base, _lock) = context(pool, config, share).await?;
    let live: std::collections::HashSet<_> = sqlx::query_scalar::<_, String>(
        "SELECT path FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND deleted_at=0",
    )
    .bind(owner)
    .bind(&share.root_key)
    .fetch_all(pool)
    .await
    .map_err(|_| Error::NotFound)?
    .into_iter()
    .collect();
    let mut files = vec![];
    for (link, path) in album_entries(&dir, &base)
        .await
        .map_err(|_| Error::NotFound)?
    {
        let name = link
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(Error::NotFound)?;
        if !name.starts_with('.')
            && live.contains(&path)
            && let Ok(file) = original(&base, &path).await
        {
            files.push((name.to_owned(), file));
        }
    }
    files.sort_unstable();
    Ok(files)
}

pub async fn album_listing(
    state: &AppState,
    share: &Share,
) -> Result<Vec<nasfiles_core::models::FileEntry>, Error> {
    let files = album_files(&state.pool, &state.config, share).await?;
    let mut entries = vec![];
    for (name, file) in files {
        if let Ok(meta) = tokio::fs::metadata(&file).await {
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            entries.push(nasfiles_core::models::FileEntry {
                mime_type: mime_guess::from_path(&name).first().map(|m| m.to_string()),
                name,
                size: meta.len(),
                is_dir: false,
                modified_at,
                has_thumbnail: crate::thumb::kind::supports_thumbnail_path(
                    &file,
                    !state.config.no_server_side_execution,
                ),
                media_info: None,
                image_info: None,
                item_count: None,
                gallery_feedback: None,
            });
        }
    }
    Ok(entries)
}
