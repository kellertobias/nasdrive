//! Originals remain normal share files. Album directories are private so generic
//! share operations can never dereference a link when deleting an album member.
use crate::{
    auth::middleware::CurrentUser,
    fs::roots::{RequiredCap, resolve_root},
    state::AppState,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode as Status,
};

use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path as FsPath, PathBuf};
use tokio::fs;

fn digest(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}
fn albums(state: &AppState, user: &str, root: &str) -> PathBuf {
    state
        .config
        .data_dir
        .join("photo-albums")
        .join(digest(user))
        .join(digest(root))
}
fn internal<E: std::fmt::Display>(error: E) -> Status {
    tracing::error!("Photo library: {error}");
    Status::INTERNAL_SERVER_ERROR
}

fn filename(path: &str) -> Result<&str, Status> {
    let path = path.strip_prefix("Pictures/").unwrap_or(path);
    let Some((date, file)) = path.rsplit_once('/') else {
        return Err(Status::BAD_REQUEST);
    };
    let Some((hash, ext)) = file.split_once('.') else {
        return Err(Status::BAD_REQUEST);
    };
    if date.len() != 10
        || time::Date::parse(
            date,
            time::macros::format_description!("[year]/[month]/[day]"),
        )
        .is_err()
        || hash.len() != 64
        || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        || (kind::raw_type(ext).is_none()
            && !matches!(
                ext,
                "jpg"
                    | "jpeg"
                    | "heic"
                    | "heif"
                    | "png"
                    | "webp"
                    | "gif"
                    | "tiff"
                    | "avif"
                    | "bmp"
                    | "mov"
                    | "mp4"
            ))
    {
        return Err(Status::BAD_REQUEST);
    }
    Ok(file)
}

fn album(base: &FsPath, name: &str) -> Result<PathBuf, Status> {
    if name.trim() != name
        || name.is_empty()
        || name.len() > 120
        || name.starts_with('.')
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return Err(Status::BAD_REQUEST);
    }
    Ok(base.join(name))
}

#[cfg(unix)]
async fn link(source: PathBuf, destination: PathBuf) -> Result<(), Status> {
    match fs::symlink(&source, &destination).await {
        Ok(()) => Ok(()),
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && fs::read_link(&destination).await.ok() == Some(source) =>
        {
            Ok(())
        }
        Err(e) => Err(internal(e)),
    }
}
#[cfg(not(unix))]
async fn link(_: PathBuf, _: PathBuf) -> Result<(), Status> {
    Err(Status::NOT_IMPLEMENTED)
}

#[cfg(all(test, unix))]
#[tokio::test]
async fn album_is_private_and_unlink_preserves_original() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    for invalid in ["", "..", "a/b", "../a", "a\\b"] {
        assert!(album(dir, invalid).is_err())
    }
    let path = format!("2024/02/29/{}.heic", "a".repeat(64));
    assert!(filename(&path.replace("2024", "2023")).is_err());
    assert!(filename("../other.jpg").is_err());
    let original = dir.join("original");
    fs::write(&original, b"original").await.unwrap();
    let dest = dir.join(filename(&path).unwrap());
    link(original.clone(), dest.clone()).await.unwrap();
    assert_eq!(fs::read_link(&dest).await.unwrap(), original);
    fs::remove_file(dest).await.unwrap();
    assert_eq!(fs::read(original).await.unwrap(), b"original");
}

mod analysis;
mod inbox;
pub use inbox::{
    jobs::{Scans, scan_status, start_scan},
    spawn_inbox,
};
mod ingest;
mod kind;
pub use ingest::import;
use nasfiles_core::models::AuthUser;
use std::io::ErrorKind;
use tokio::sync::Mutex;

// Bound memory independently of the number of users. Serialise publishing,
// album changes and reads per library, never the incoming network transfer.
async fn guard(user: &str, root: &str) -> tokio::sync::MutexGuard<'static, ()> {
    static LOCKS: [Mutex<()>; 64] = [const { Mutex::const_new(()) }; 64];
    LOCKS[Sha256::digest(format!("{user}/{root}"))[0] as usize % 64]
        .lock()
        .await
}

mod duplicates;
pub use duplicates::review_duplicates;
mod policy;
pub use policy::{save_filter, save_types, select, settings, source};
mod sharing;
pub use sharing::{album_file, album_files, album_listing, check_album};

fn writable(state: &AppState, user: &AuthUser, root: &str) -> Result<PathBuf, Status> {
    if !user.can_read(root) {
        return Err(Status::FORBIDDEN);
    }
    resolve_root(&state.config, user, root, RequiredCap::Write).map_err(|_| Status::FORBIDDEN)
}

async fn directory(path: &FsPath, create: bool) -> Result<(), Status> {
    if create
        && let Err(e) = fs::create_dir(path).await
        && e.kind() != ErrorKind::AlreadyExists
    {
        return Err(internal(e));
    }
    match fs::symlink_metadata(path).await {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(Status::CONFLICT),
        Err(e) if e.kind() == ErrorKind::NotFound => Err(Status::NOT_FOUND),
        Err(e) => Err(internal(e)),
    }
}
async fn album_root(
    state: &AppState,
    user: &str,
    root: &str,
    create: bool,
) -> Result<PathBuf, Status> {
    let dir = albums(state, user, root);
    for part in dir
        .ancestors()
        .take(3)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        directory(part, create).await?
    }
    Ok(dir)
}
async fn original(base: &FsPath, path: &str) -> Result<PathBuf, Status> {
    filename(path)?;
    let file = base.join(path);
    let canonical = fs::canonicalize(&file).await.map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            Status::NOT_FOUND
        } else {
            internal(e)
        }
    })?;
    if canonical != file || !fs::metadata(&file).await.map_err(internal)?.is_file() {
        return Err(Status::CONFLICT);
    }
    Ok(file)
}

async fn album_entries(dir: &FsPath, base: &FsPath) -> Result<Vec<(PathBuf, String)>, Status> {
    directory(dir, false).await?;
    let mut entries = fs::read_dir(dir).await.map_err(internal)?;
    let mut links = vec![];
    while let Some(entry) = entries.next_entry().await.map_err(internal)? {
        if !entry.file_type().await.map_err(internal)?.is_symlink() {
            return Err(Status::CONFLICT);
        }
        let target = fs::read_link(entry.path()).await.map_err(internal)?;
        // Compare lexically. Never follow the target while enumerating or removing.
        if let Ok(path) = target.strip_prefix(base)
            && let Some(s) = path.to_str()
            && filename(s).is_ok()
        {
            links.push((entry.path(), s.to_string()));
        } else {
            return Err(Status::CONFLICT);
        }
    }
    Ok(links)
}

async fn member(dir: &FsPath, source: &FsPath, path: &str, add: bool) -> Result<(), Status> {
    directory(dir, false).await?;
    let file = filename(path)?;
    let mut slot = None;
    // Keep legacy link names when available. Resolve same-name collisions by date.
    for candidate in [dir.join(file), dir.join(path.replace('/', "-"))] {
        match fs::read_link(&candidate).await {
            Ok(existing) if existing == source => {
                if !add {
                    fs::remove_file(candidate).await.map_err(internal)?;
                    let cover = dir.join(".cover");
                    if fs::read_link(&cover).await.as_deref().ok() == Some(source) {
                        fs::remove_file(cover).await.map_err(internal)?;
                    }
                }
                return Ok(());
            }
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if slot.is_none() {
                    slot = Some(candidate)
                }
            }
            Err(_) => return Err(Status::CONFLICT),
        }
    }
    if !add {
        return Err(Status::NOT_FOUND);
    }
    link(source.to_owned(), slot.ok_or(Status::CONFLICT)?).await
}

pub async fn list(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
) -> Result<Json<Value>, Status> {
    let owner = &policy::catalogue(&state.pool, &user.user_id, &root).await?;
    let base = resolve_root(&state.config, &user, &root, RequiredCap::Read)
        .map_err(|_| Status::FORBIDDEN)?;
    let _guard = guard(owner, &root).await;
    use sqlx::Row;
    let rows=sqlx::query(
        "SELECT path,tags,original_name,captured,favorite,hidden,device,metadata,deleted_at,face_scan,checksum,screenshot,kind_override,content_labels
         FROM photo_library WHERE owner_id=$1 AND root_key=$2
         ORDER BY path DESC,captured DESC,path DESC",
    ).bind(owner).bind(&root).fetch_all(&state.pool).await.map_err(internal)?;
    let mut faces = std::collections::HashMap::<String, Vec<Value>>::new();
    for (path,id,name,bounds,key,face_id) in sqlx::query_as::<_,(String,String,String,String,i64,String)>(
        "SELECT path,person,label,bounds,key_face,face_id FROM photo_faces WHERE owner_id=$1 AND root_key=$2 ORDER BY key_face DESC,face_id"
    ).bind(owner).bind(&root).fetch_all(&state.pool).await.map_err(internal)?{
        let bounds:Value=serde_json::from_str(&bounds).map_err(internal)?;
        faces.entry(path).or_default().push(json!({"id":id,"name":name,"bounds":bounds,"key":key!=0,"faceId":face_id}));
    }
    let mut live = std::collections::HashSet::new();
    let mut photos = vec![];
    let mut deleted = vec![];
    for row in rows {
        let path: String = row.get("path");
        let tags: String = row.get("tags");
        let name: String = row.get("original_name");
        let captured: String = row.get("captured");
        let favorite: i64 = row.get("favorite");
        let device: String = row.get("device");
        let metadata: String = row.get("metadata");
        let removed: i64 = row.get("deleted_at");
        let scan: i64 = row.get("face_scan");
        let checksum: String = row.get("checksum");
        let screenshot: i64 = row.get("screenshot");
        let override_kind: String = row.get("kind_override");
        let labels: String = row.get("content_labels");
        let mut exif: Value = serde_json::from_str(&metadata).unwrap_or_else(|_| json!({}));
        if let Some(fields) = exif.as_object_mut() {
            fields.remove("_apple_location");
        }
        let visual = exif.as_object_mut().and_then(|map| map.remove("visual"));
        let people = faces.remove(&path).unwrap_or_default();
        let indexed = exif
            .as_object_mut()
            .and_then(|map| map.remove("_types"))
            .is_some();
        let detected = kind::classify(&path, &name, &exif, screenshot != 0);
        let kind = if override_kind.is_empty() {
            detected
        } else {
            &override_kind
        };
        let item = json!({"kind":kind,"kindOverride":override_kind,"labels":labels.trim(),"path":path,"tags":tags,"name":name,"captured":captured,"favorite":favorite!=0,"hidden":row.get::<i64,_>("hidden")!=0,
            "device":device,"exif":exif,"deletedAt":removed,"faces":people,"scanned":scan!=0,
            "indexed":indexed || state.config.no_server_side_execution,"checksum":checksum,"visual":visual});
        if removed == 0 {
            live.insert(path);
            photos.push(item)
        } else {
            deleted.push(item)
        }
    }
    deleted.sort_by_key(|item| std::cmp::Reverse(item["deletedAt"].as_i64()));
    let mut groups = Vec::new();
    match album_root(&state, owner, &root, false).await {
        Ok(parent) => {
            let base = fs::canonicalize(base).await.map_err(internal)?;
            let mut dirs = fs::read_dir(parent).await.map_err(internal)?;
            while let Some(entry) = dirs.next_entry().await.map_err(internal)? {
                if !entry.file_type().await.map_err(internal)?.is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                let mut paths = Vec::new();
                let mut cover = None;
                for (link, path) in album_entries(&entry.path(), &base).await? {
                    if !live.contains(&path) {
                        continue;
                    }
                    if link.ends_with(".cover") {
                        cover = Some(path)
                    } else {
                        paths.push(path)
                    }
                }
                paths.sort_unstable_by(|a, b| b.cmp(a));
                let members: Vec<_> = paths
                    .iter()
                    .map(|s| s.rsplit('/').next().unwrap())
                    .collect();
                groups.push(json!({"name":name,"members":members,"paths":paths,"cover":cover.filter(|p|paths.contains(p))}));
            }
            groups.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        }
        Err(Status::NOT_FOUND) => {}
        Err(status) => return Err(status),
    }
    Ok(Json(
        json!({"photos":photos,"albums":groups,"deleted":deleted,"faceDetection":analysis::available(&state)}),
    ))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Change {
    AppleMetadata {
        path: String,
        captured: Option<String>,
        latitude: Option<f64>,
        longitude: Option<f64>,
        favorite: bool,
    },
    Details {
        path: Option<String>,
        paths: Option<Vec<String>>,
        date: Option<String>,
        kind: Option<String>,
    },
    Register {
        path: String,
    },
    Tags {
        path: String,
        tags: String,
    },
    Hidden {
        paths: Vec<String>,
        value: bool,
    },
    Favorite {
        path: String,
        value: bool,
    },
    Album {
        name: String,
    },
    Rename {
        name: String,
        new_name: String,
    },
    DeleteAlbum {
        name: String,
    },
    Add {
        name: String,
        path: String,
    },
    Remove {
        name: String,
        path: String,
    },
    Cover {
        name: String,
        path: String,
    },
    Trash {
        path: String,
    },
    Restore {
        path: String,
    },
    Analyze {
        path: String,
    },
    SeparateFace {
        person: String,
        face: String,
        path: String,
    },
    KeyFace {
        person: String,
        face: String,
    },
    NamePerson {
        person: String,
        name: String,
    },
    MergePeople {
        person: String,
        target: String,
    },
    Forget {
        path: String,
    },
    Repair,
}

async fn registered(state: &AppState, user: &str, root: &str, path: &str) -> Result<(), Status> {
    sqlx::query_scalar::<_, String>(
        "SELECT path FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3 AND deleted_at=0",
    )
    .bind(user)
    .bind(root)
    .bind(path)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal)?
    .ok_or(Status::NOT_FOUND)?;
    Ok(())
}

async fn forget(
    state: &AppState,
    user: &str,
    root: &str,
    base: &FsPath,
    dir: &FsPath,
    path: &str,
) -> Result<(), Status> {
    filename(path)?;
    let mut dirs = fs::read_dir(dir).await.map_err(internal)?;
    while let Some(album) = dirs.next_entry().await.map_err(internal)? {
        if !album.file_type().await.map_err(internal)?.is_dir() {
            continue;
        }
        if let Err(e) = member(&album.path(), &base.join(path), path, false).await
            && e != Status::NOT_FOUND
        {
            return Err(e);
        }
    }
    let mut tx = state.pool.begin().await.map_err(internal)?;
    sqlx::query("DELETE FROM photo_faces WHERE owner_id=$1 AND root_key=$2 AND path=$3")
        .bind(user)
        .bind(root)
        .bind(path)
        .execute(&mut *tx)
        .await
        .map_err(internal)?;
    sqlx::query("DELETE FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3")
        .bind(user)
        .bind(root)
        .bind(path)
        .execute(&mut *tx)
        .await
        .map_err(internal)?;
    tx.commit().await.map_err(internal)
}

pub async fn change(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
    Json(change): Json<Change>,
) -> Result<Status, Status> {
    let scope = policy::catalogue(&state.pool, &user.user_id, &root).await?;
    let base = fs::canonicalize(writable(&state, &user, &root)?)
        .await
        .map_err(internal)?;
    let user = &scope;
    let _guard = guard(user, &root).await;
    let dir = album_root(&state, user, &root, true).await?;
    match change {
        Change::AppleMetadata {
            path,
            captured,
            latitude,
            longitude,
            favorite,
        } => {
            registered(&state, user, &root, &path).await?;
            if let Some(value) = &captured {
                let format = time::macros::format_description!(
                    "[year]-[month]-[day]T[hour]:[minute]:[second]"
                );
                if value.len() != 19 || time::PrimitiveDateTime::parse(value, format).is_err() {
                    return Err(Status::BAD_REQUEST);
                }
            }
            let mut metadata: Value = serde_json::from_str(&sqlx::query_scalar::<_,String>(
                "SELECT metadata FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3")
                .bind(user).bind(&root).bind(&path).fetch_one(&state.pool).await.map_err(internal)?)
                .unwrap_or_else(|_| json!({}));
            match (latitude, longitude) {
                (Some(lat), Some(lon)) if lat.abs() <= 90.0 && lon.abs() <= 180.0 => {
                    metadata["GPSLatitude"] = json!(lat);
                    metadata["GPSLongitude"] = json!(lon);
                    metadata["_apple_location"] = json!(true);
                }
                (None, None) => (),
                _ => return Err(Status::BAD_REQUEST),
            }
            sqlx::query("UPDATE photo_library SET captured=COALESCE($1,captured),metadata=$2,favorite=CASE WHEN $3=1 THEN 1 ELSE favorite END WHERE owner_id=$4 AND root_key=$5 AND path=$6")
                .bind(captured).bind(metadata.to_string()).bind(i64::from(favorite)).bind(user).bind(&root).bind(path)
                .execute(&state.pool).await.map_err(internal)?;
        }
        Change::Details {
            path,
            paths,
            date,
            kind,
        } => {
            let paths = match (path, paths) {
                (Some(path), None) => vec![path],
                (None, Some(paths)) if !paths.is_empty() => paths,
                _ => return Err(Status::BAD_REQUEST),
            };
            if date.is_none() && kind.is_none() {
                return Err(Status::BAD_REQUEST);
            }
            if let Some(value) = &kind {
                if !value.is_empty()
                    && !policy::image_types(&state.pool)
                        .await?
                        .iter()
                        .any(|t| t.enabled && t.id == *value)
                {
                    return Err(Status::BAD_REQUEST);
                }
                if paths
                    .iter()
                    .all(|p| p.ends_with(".mp4") || p.ends_with(".mov"))
                {
                    return Err(Status::BAD_REQUEST);
                }
            }
            if let Some(value) = &date {
                let format = time::macros::format_description!("[year]-[month]-[day]");
                if value.len() != 10 || time::Date::parse(value, format).is_err() {
                    return Err(Status::BAD_REQUEST);
                }
            }
            let mut tx = state.pool.begin().await.map_err(internal)?;
            for path in paths {
                let image_kind = if path.ends_with(".mp4") || path.ends_with(".mov") {
                    None
                } else {
                    kind.as_ref()
                };
                let result = sqlx::query("UPDATE photo_library SET captured=CASE WHEN CAST($1 AS TEXT) IS NULL THEN captured ELSE CAST($1 AS TEXT) || substr(captured,11) END, kind_override=COALESCE($2,kind_override) WHERE owner_id=$3 AND root_key=$4 AND path=$5 AND deleted_at=0")
                    .bind(&date).bind(image_kind).bind(user).bind(&root).bind(&path).execute(&mut *tx).await.map_err(internal)?;
                if result.rows_affected() != 1 {
                    return Err(Status::NOT_FOUND);
                }
            }
            tx.commit().await.map_err(internal)?;
        }
        Change::Analyze { path } => {
            registered(&state, user, &root, &path).await?;
            let file = original(&base, &path).await?;
            if !analysis::inspect(&state, user, &root, &path, &file, true).await? {
                return Err(Status::UNPROCESSABLE_ENTITY);
            }
        }
        Change::SeparateFace { person, face, path } => {
            registered(&state, user, &root, &path).await?;
            // Leave face_scan set. A correction must survive later background analysis.
            let result=sqlx::query("UPDATE photo_faces SET person=$1,label='',key_face=0 WHERE owner_id=$2 AND root_key=$3 AND person=$4 AND face_id=$5 AND path=$6")
                .bind(uuid::Uuid::new_v4().to_string()).bind(user).bind(&root).bind(person).bind(face).bind(path)
                .execute(&state.pool).await.map_err(internal)?;
            if result.rows_affected() != 1 {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::KeyFace { person, face } => {
            let path=sqlx::query_scalar::<_,String>("SELECT path FROM photo_faces WHERE owner_id=$1 AND root_key=$2 AND person=$3 AND face_id=$4")
                .bind(user).bind(&root).bind(&person).bind(&face).fetch_optional(&state.pool).await.map_err(internal)?.ok_or(Status::NOT_FOUND)?;
            registered(&state, user, &root, &path).await?;
            sqlx::query("UPDATE photo_faces SET key_face=CASE WHEN face_id=$1 THEN 1 ELSE 0 END WHERE owner_id=$2 AND root_key=$3 AND person=$4")
                .bind(face).bind(user).bind(&root).bind(person).execute(&state.pool).await.map_err(internal)?;
        }
        Change::NamePerson { person, name } => {
            let name = name.trim();
            if name.len() > 120 || name.chars().any(char::is_control) {
                return Err(Status::BAD_REQUEST);
            }
            let result = sqlx::query(
                "UPDATE photo_faces SET label=$1 WHERE owner_id=$2 AND root_key=$3 AND person=$4",
            )
            .bind(name)
            .bind(user)
            .bind(&root)
            .bind(person)
            .execute(&state.pool)
            .await
            .map_err(internal)?;
            if result.rows_affected() == 0 {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::MergePeople { person, target } => {
            if person == target {
                return Err(Status::BAD_REQUEST);
            }
            let label=sqlx::query_scalar::<_,String>("SELECT label FROM photo_faces WHERE owner_id=$1 AND root_key=$2 AND person=$3 LIMIT 1")
                .bind(user).bind(&root).bind(&target).fetch_optional(&state.pool).await.map_err(internal)?.ok_or(Status::NOT_FOUND)?;
            let result=sqlx::query("UPDATE photo_faces SET person=$1,label=$2,key_face=0 WHERE owner_id=$3 AND root_key=$4 AND person=$5")
                .bind(target).bind(label).bind(user).bind(&root).bind(person).execute(&state.pool).await.map_err(internal)?;
            if result.rows_affected() == 0 {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::Trash { ref path } | Change::Restore { ref path } => {
            let deleted = if matches!(change, Change::Trash { .. }) {
                crate::state::now_ms()
            } else {
                original(&base, path).await?;
                0
            };
            let result=sqlx::query("UPDATE photo_library SET deleted_at=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4")
                .bind(deleted).bind(user).bind(&root).bind(path).execute(&state.pool).await.map_err(internal)?;
            if result.rows_affected() == 0 {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::Register { path } => {
            if path.starts_with("Pictures/") != user.starts_with("personal:") {
                return Err(Status::BAD_REQUEST);
            }
            let file = original(&base, &path).await?;
            let hash = ingest::hash_file(&file, state.config.max_upload_file_size).await?;
            if !filename(&path)?.starts_with(&hash) {
                return Err(Status::CONFLICT);
            }
            sqlx::query("INSERT INTO photo_library(owner_id,root_key,path,checksum,added_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
                .bind(user).bind(&root).bind(path).bind(hash).bind(crate::state::now_ms()).execute(&state.pool).await.map_err(internal)?;
        }
        Change::Tags { path, tags } => {
            if tags.len() > 1024 || tags.chars().any(char::is_control) {
                return Err(Status::BAD_REQUEST);
            }
            let tags = tags
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ");
            if sqlx::query(
                "UPDATE photo_library SET tags=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4",
            )
            .bind(tags)
            .bind(user)
            .bind(&root)
            .bind(path)
            .execute(&state.pool)
            .await
            .map_err(internal)?
            .rows_affected()
                == 0
            {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::Hidden { paths, value } => {
            if paths.is_empty() {
                return Err(Status::BAD_REQUEST);
            }
            let mut tx = state.pool.begin().await.map_err(internal)?;
            for path in paths {
                let result = sqlx::query("UPDATE photo_library SET hidden=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4 AND deleted_at=0")
                    .bind(i64::from(value)).bind(user).bind(&root).bind(path).execute(&mut *tx).await.map_err(internal)?;
                if result.rows_affected() != 1 {
                    return Err(Status::NOT_FOUND);
                }
            }
            tx.commit().await.map_err(internal)?;
        }
        Change::Favorite { path, value } => {
            let result = sqlx::query(
                "UPDATE photo_library SET favorite=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4",
            )
                .bind(i64::from(value)).bind(user).bind(&root).bind(path).execute(&state.pool).await.map_err(internal)?;
            if result.rows_affected() == 0 {
                return Err(Status::NOT_FOUND);
            }
        }
        Change::Album { name } => fs::create_dir(album(&dir, &name)?).await.map_err(|e| {
            if e.kind() == ErrorKind::AlreadyExists {
                Status::CONFLICT
            } else {
                internal(e)
            }
        })?,
        Change::Rename { name, new_name } => {
            let from = album(&dir, &name)?;
            directory(&from, false).await?;
            let dest = album(&dir, &new_name)?;
            if fs::symlink_metadata(&dest).await.is_ok() {
                return Err(Status::CONFLICT);
            }
            fs::rename(&from, &dest).await.map_err(internal)?;
            if let Err(e)=sqlx::query("UPDATE shares SET relative_path=$1 WHERE root_kind=$2 AND root_key=$3 AND relative_path=$4 AND revoked_at IS NULL")
                .bind(new_name).bind(sharing::kind(user)).bind(&root).bind(name).execute(&state.pool).await{
                fs::rename(dest,from).await.map_err(internal)?;
                return Err(internal(e));
            }
        }
        Change::DeleteAlbum { name } => {
            let target = album(&dir, &name)?;
            let items = album_entries(&target, &base).await?;
            sqlx::query("UPDATE shares SET revoked_at=$1 WHERE root_kind=$2 AND root_key=$3 AND relative_path=$4 AND revoked_at IS NULL")
                .bind(crate::state::now_ms()).bind(sharing::kind(user)).bind(&root).bind(name).execute(&state.pool).await.map_err(internal)?;
            for (file, _) in items {
                fs::remove_file(file).await.map_err(internal)?
            }
            fs::remove_dir(target).await.map_err(internal)?;
        }
        Change::Add { name, path } => {
            registered(&state, user, &root, &path).await?;
            member(
                &album(&dir, &name)?,
                &original(&base, &path).await?,
                &path,
                true,
            )
            .await?;
        }
        Change::Remove { name, path } => {
            member(&album(&dir, &name)?, &base.join(&path), &path, false).await?
        }
        Change::Cover { name, path } => {
            let target = album(&dir, &name)?;
            registered(&state, user, &root, &path).await?;
            let source = original(&base, &path).await?;
            if !album_entries(&target, &base)
                .await?
                .iter()
                .any(|(l, p)| !l.ends_with(".cover") && p == &path)
            {
                return Err(Status::CONFLICT);
            }
            let staged = dir.join(format!(".cover-{}", uuid::Uuid::new_v4()));
            link(source, staged.clone()).await?;
            fs::rename(staged, target.join(".cover"))
                .await
                .map_err(internal)?;
        }
        Change::Forget { path } => forget(&state, user, &root, &base, &dir, &path).await?,
        Change::Repair => {
            let paths = sqlx::query_scalar::<_, String>(
                "SELECT path FROM photo_library WHERE owner_id=$1 AND root_key=$2",
            )
            .bind(user)
            .bind(&root)
            .fetch_all(&state.pool)
            .await
            .map_err(internal)?;
            for path in paths {
                if matches!(original(&base, &path).await, Err(Status::NOT_FOUND)) {
                    forget(&state, user, &root, &base, &dir, &path).await?;
                }
            }
        }
    }
    Ok(Status::NO_CONTENT)
}
