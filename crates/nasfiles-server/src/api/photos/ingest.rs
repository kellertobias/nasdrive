//! Publish without replacing existing originals. Only the automatic inbox
//! worker may clean up a source after its library entry has committed.
use super::*;
use crate::fs::image_info;
use axum::{body::Body, extract::Query};
use futures_lite::StreamExt;
use time::{Date, OffsetDateTime, PrimitiveDateTime, macros::format_description};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Deserialize, Default)]
pub struct Options {
    name: Option<String>,
    date: Option<String>,
    album: Option<String>,
    source: Option<String>,
    source_root: Option<String>,
    backup_mode: Option<String>,
    device: Option<String>,
    screenshot: Option<bool>,
}

pub(super) async fn hash_file(path: &FsPath, limit: u64) -> Result<String, Status> {
    let file = fs::File::open(path).await.map_err(internal)?;
    hash_open(file, limit).await
}

pub(super) async fn hash_open(mut file: fs::File, limit: u64) -> Result<String, Status> {
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    let mut total = 0;
    loop {
        let n = file.read(&mut buffer).await.map_err(internal)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > limit {
            return Err(Status::PAYLOAD_TOO_LARGE);
        }
        hash.update(&buffer[..n]);
    }
    Ok(hex::encode(hash.finalize()))
}

// Look up creation time in the movie header without loading video samples.
// A movie can store moov after a multi-gigabyte mdat. Skip boxes by size and
// bound the number of seeks even for a file containing many tiny boxes.
fn container_date(path: &FsPath, movie: bool) -> Result<Option<PrimitiveDateTime>, Status> {
    use std::io::{Read, Seek, SeekFrom};
    let invalid = Status::UNPROCESSABLE_ENTITY;
    let mut file = std::fs::File::open(path).map_err(internal)?;
    let mut end = file.metadata().map_err(internal)?.len();
    let mut pos = 0u64;
    let mut in_movie = false;
    for _ in 0..4096 {
        if end - pos < 8 {
            break;
        }
        file.seek(SeekFrom::Start(pos)).map_err(internal)?;
        let mut word = [0; 4];
        let mut kind = [0; 4];
        file.read_exact(&mut word).map_err(|_| invalid)?;
        file.read_exact(&mut kind).map_err(|_| invalid)?;
        let (size, header) = match u32::from_be_bytes(word) {
            0 => (end - pos, 8),
            1 => {
                let mut wide = [0; 8];
                file.read_exact(&mut wide).map_err(|_| invalid)?;
                (u64::from_be_bytes(wide), 16)
            }
            n => (u64::from(n), 8),
        };
        if size < header || size > end - pos {
            return Err(invalid);
        }
        if !movie && &kind == b"meta" && size - header >= 12 {
            // HEIF and AVIF require a full metadata box with child boxes.
            return Ok(None);
        }
        if movie && !in_movie && &kind == b"moov" {
            in_movie = true;
            end = pos + size;
            pos += header;
        } else if in_movie && &kind == b"mvhd" {
            if size - header < 12 {
                return Err(invalid);
            }
            file.read_exact(&mut word).map_err(|_| invalid)?;
            let mut time = [0; 8];
            let start = match word[0] {
                0 => 4,
                1 => 0,
                _ => return Err(invalid),
            };
            file.read_exact(&mut time[start..]).map_err(|_| invalid)?;
            // QuickTime epoch is 1904-01-01. Zero usually means unspecified.
            let seconds = i64::from_be_bytes(time);
            return Ok(seconds
                .checked_sub(2_082_844_800)
                .filter(|v| *v > 0)
                .and_then(|v| OffsetDateTime::from_unix_timestamp(v).ok())
                .map(|d| PrimitiveDateTime::new(d.date(), d.time())));
        } else {
            pos += size;
        }
    }
    Err(invalid)
}

fn media(
    path: &FsPath,
    name: &str,
    config: &crate::config::AppConfig,
) -> Result<(&'static str, Option<PrimitiveDateTime>), Status> {
    use std::io::Read;
    let mut header = Vec::new();
    std::fs::File::open(path)
        .map_err(internal)?
        .take(1024 * 1024)
        .read_to_end(&mut header)
        .map_err(internal)?;
    let mut exif = std::collections::BTreeMap::new();
    let hint = FsPath::new(name)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let ext = if hint == "mov" && header.starts_with(b"\0\0\0\x08wide") {
        "mov"
    } else if header.get(4..8) == Some(b"ftyp") {
        let size = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        if size < 16 || size + 8 > header.len() {
            return Err(Status::UNPROCESSABLE_ENTITY);
        }
        match header.get(8..12) {
            Some(b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1" | b"heis") => "heic",
            Some(b"avif" | b"avis") => "avif",
            Some(b"qt  ") => "mov",
            Some(
                b"isom" | b"iso2" | b"mp41" | b"mp42" | b"avc1" | b"M4V " | b"mp4v" | b"FACE"
                | b"XAVC",
            ) => "mp4",
            _ => return Err(Status::UNSUPPORTED_MEDIA_TYPE),
        }
    } else {
        let format = image::guess_format(&header).map_err(|_| Status::UNSUPPORTED_MEDIA_TYPE)?;
        use image::ImageFormat::*;
        let ext = match format {
            Jpeg => "jpg",
            Png => "png",
            WebP => "webp",
            Bmp => "bmp",
            Gif => "gif",
            Tiff if hint == "dng" => "dng",
            Tiff if hint == "arw" => "arw",
            Tiff => "tiff",
            _ => return Err(Status::UNSUPPORTED_MEDIA_TYPE),
        };
        let mut reader = image::ImageReader::open(path).map_err(internal)?;
        reader.set_format(format);
        let (w, h) = reader
            .into_dimensions()
            .map_err(|_| Status::UNPROCESSABLE_ENTITY)?;
        let (max_w, max_h) = if format == Jpeg && !config.no_server_side_execution {
            use crate::thumb::image::panorama_limit;
            (
                panorama_limit(config.thumbnail_max_image_width),
                panorama_limit(config.thumbnail_max_image_height),
            )
        } else {
            (
                config.thumbnail_max_image_width,
                config.thumbnail_max_image_height,
            )
        };
        if w == 0
            || h == 0
            || w > max_w
            || h > max_h
            || (format == Jpeg && u64::from(w) * u64::from(h) > 180_000_000)
        {
            return Err(Status::PAYLOAD_TOO_LARGE);
        }
        if format == Jpeg {
            exif = image_info::read_jpeg_exif(path).unwrap_or_default()
        }
        ext
    };
    if matches!(ext, "mov" | "mp4") {
        return Ok((ext, container_date(path, true)?));
    }
    if matches!(ext, "heic" | "avif") {
        container_date(path, false)?;
    }
    if matches!(ext, "heic" | "avif" | "dng" | "tiff" | "arw" | "png")
        && let Some(pos) = header
            .windows(4)
            .position(|w| w == b"II*\0" || w == b"MM\0*")
    {
        exif = image_info::parse_tiff_exif(&header[pos..]);
    }
    let taken = ["DateTimeOriginal", "DateTime"].iter().find_map(|k| {
        exif.get(*k).and_then(|v| {
            PrimitiveDateTime::parse(
                v,
                format_description!("[year]:[month]:[day] [hour]:[minute]:[second]"),
            )
            .ok()
        })
    });
    Ok((ext, taken))
}

async fn stage(
    base: &FsPath,
    body: Body,
    limit: u64,
) -> Result<(tempfile::TempPath, String), Status> {
    let tmp = tempfile::Builder::new()
        .prefix(".nasdrive-photo-")
        .tempfile_in(base)
        .map_err(internal)?;
    let (file, path) = tmp.into_parts();
    let mut file = fs::File::from_std(file);
    let mut stream = body.into_data_stream();
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| Status::BAD_REQUEST)?;
        size += chunk.len() as u64;
        if size > limit {
            return Err(Status::PAYLOAD_TOO_LARGE);
        }
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(internal)?;
    }
    file.flush().await.map_err(internal)?;
    Ok((path, hex::encode(hash.finalize())))
}

pub async fn import(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
    Query(options): Query<Options>,
    body: Body,
) -> Result<Json<Value>, Status> {
    process(state, user, root, options, body, None).await
}

pub(super) async fn from_inbox(
    state: &AppState,
    user: &AuthUser,
    root: &str,
    pending: &inbox::Pending,
) -> Result<(), Status> {
    let (file, modified, lease, verify_movie) = pending.ready().await?;
    pending.verify(state, user, root).await?;
    lease.check()?;
    let options = Options {
        name: Some(pending.filename()?),
        device: Some("NAS · _import".into()),
        date: Some(OffsetDateTime::from(modified).date().to_string()),
        backup_mode: Some(pending.mode.to_owned()),
        ..Default::default()
    };
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(file));
    let _ = process(
        state.clone(),
        user.clone(),
        root.to_owned(),
        options,
        body,
        Some((pending, &lease, verify_movie)),
    )
    .await?;
    Ok(())
}

async fn process(
    state: AppState,
    user: AuthUser,
    root: String,
    options: Options,
    body: Body,
    pending: Option<(&inbox::Pending, &inbox::lease::Lease, bool)>,
) -> Result<Json<Value>, Status> {
    let scope = policy::catalogue(&state.pool, &user.user_id, &root).await?;
    if let Some(expected) = &options.backup_mode {
        let active = policy::configured(&state.pool).await?;
        if expected != policy::mode(active.as_deref()) {
            return Err(Status::CONFLICT);
        }
    }
    let base = fs::canonicalize(writable(&state, &user, &root)?)
        .await
        .map_err(internal)?;
    let mut fallback = options
        .date
        .as_deref()
        .map(|value| {
            Date::parse(value, format_description!("[year]-[month]-[day]"))
                .map_err(|_| Status::BAD_REQUEST)
        })
        .transpose()?;
    let device = if options.source.is_some() {
        "NAS share".to_owned()
    } else {
        options.device.unwrap_or_default()
    };
    if device.len() > 100 || device.chars().any(char::is_control) {
        return Err(Status::BAD_REQUEST);
    }
    let mut name = options.name.unwrap_or_default();
    let body = if let Some(source) = options.source {
        let base = policy::source_base(
            &state,
            &user,
            &root,
            options.source_root.as_deref().unwrap_or(&root),
        )?;
        let path =
            nasfiles_core::safe_path::resolve(&base, &source).map_err(|_| Status::NOT_FOUND)?;
        let metadata = fs::metadata(&path).await.map_err(internal)?;
        if !metadata.is_file() || path != base.join(&source) {
            return Err(Status::BAD_REQUEST);
        }
        name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        if fallback.is_none() {
            fallback = metadata
                .modified()
                .ok()
                .map(|t| OffsetDateTime::from(t).date())
        }
        Body::from_stream(tokio_util::io::ReaderStream::new(
            fs::File::open(path).await.map_err(internal)?,
        ))
    } else {
        body
    };
    if name.len() > 512 || name.contains(['/', '\\']) || name.chars().any(char::is_control) {
        return Err(Status::BAD_REQUEST);
    }
    let limit = state
        .config
        .max_upload_file_size
        .min(state.config.max_upload_request_size);
    let (temp, hash) = stage(&base, body, limit).await?;
    let config = state.config.clone();
    let source = temp.to_path_buf();
    let hint = name.clone();
    // RAW containers overlap TIFF and ISO BMFF. Verify the actual type and
    // dimensions before publication, including unnamed Photos picker data.
    let requested = FsPath::new(&hint)
        .extension()
        .and_then(|v| v.to_str())
        .and_then(kind::raw_type);
    let probe = if (requested.is_some() || hint.is_empty()) && !config.no_server_side_execution {
        analysis::metadata(&source).await
    } else {
        Value::Null
    };
    let (ext, capture) = if let Some(raw) = probe["FileType"].as_str().and_then(kind::raw_type) {
        let w = probe["ImageWidth"].as_u64().unwrap_or_default();
        let h = probe["ImageHeight"].as_u64().unwrap_or_default();
        if w == 0 || h == 0 {
            return Err(Status::UNPROCESSABLE_ENTITY);
        }
        if w > u64::from(config.thumbnail_max_image_width)
            || h > u64::from(config.thumbnail_max_image_height)
        {
            return Err(Status::PAYLOAD_TOO_LARGE);
        }
        let taken = probe["DateTimeOriginal"].as_str().and_then(|v| {
            PrimitiveDateTime::parse(
                v,
                format_description!("[year]:[month]:[day] [hour]:[minute]:[second]"),
            )
            .ok()
        });
        (raw, taken)
    } else {
        if requested.is_some()
            && (probe["FileType"].is_string() || !matches!(requested, Some("arw" | "dng")))
        {
            return Err(Status::UNSUPPORTED_MEDIA_TYPE);
        }
        tokio::task::spawn_blocking(move || media(&source, &hint, &config))
            .await
            .map_err(internal)??
    };
    if matches!(pending, Some((_, _, true))) {
        if state.config.no_server_side_execution || !matches!(ext, "mov" | "mp4") {
            return Err(Status::UNPROCESSABLE_ENTITY);
        }
        let mut decoder = tokio::process::Command::new("ffmpeg");
        decoder
            .kill_on_drop(true)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                "-protocol_whitelist",
                "file",
                "-threads",
                "2",
                "-f",
                "mov",
                "-i",
            ])
            .arg(temp.as_os_str())
            .args(["-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        if !matches!(tokio::time::timeout(std::time::Duration::from_secs(300),decoder.status()).await,Ok(Ok(status)) if status.success())
        {
            return Err(Status::UNPROCESSABLE_ENTITY);
        }
    }
    let date = capture
        .map(|dt| dt.date())
        .or(fallback)
        .unwrap_or_else(|| OffsetDateTime::now_utc().date());
    // A long upload may overlap an admin changing the destination policy.
    if policy::catalogue(&state.pool, &user.user_id, &root).await? != scope {
        return Err(Status::CONFLICT);
    }
    let lock = guard(&scope, &root).await;
    if let Some((drop, lease, _)) = pending {
        lease.check()?;
        drop.verify(&state, &user, &root).await?;
    }
    let user = &scope;
    let target = if let Some(name) = options.album {
        let dir = album(&album_root(&state, user, &root, false).await?, &name)?;
        directory(&dir, false).await?;
        Some(dir)
    } else {
        None
    };
    let prior = sqlx::query_scalar::<_, String>(
        "SELECT path FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND checksum=$3
         ORDER BY deleted_at,path LIMIT 1",
    )
    .bind(user)
    .bind(&root)
    .bind(&hash)
    .fetch_optional(&state.pool)
    .await
    .map_err(internal)?;
    let path = prior.unwrap_or_else(|| {
        format!(
            "{}{}/{hash}.{ext}",
            if scope.starts_with("personal:") {
                "Pictures/"
            } else {
                ""
            },
            date.to_string().replace('-', "/")
        )
    });
    filename(&path)?;
    let captured = capture
        .map(|dt| {
            dt.format(format_description!(
                "[year]-[month]-[day]T[hour]:[minute]:[second]"
            ))
        })
        .transpose()
        .map_err(internal)?
        .unwrap_or_else(|| path.strip_prefix("Pictures/").unwrap_or(&path)[..10].replace('/', "-"));

    let mut folder = base.clone();
    for segment in path
        .rsplit_once('/')
        .ok_or(Status::BAD_REQUEST)?
        .0
        .split('/')
    {
        folder.push(segment);
        directory(&folder, true).await?;
    }
    let dest = base.join(&path);
    if let Some((_, lease, _)) = pending {
        lease.check()?;
    }
    let duplicate = match fs::hard_link(&temp, &dest).await {
        Ok(()) => false,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            let existing = original(&base, &path).await?;
            if hash_file(&existing, limit).await? != hash {
                return Err(Status::CONFLICT);
            }
            true
        }
        Err(e) => return Err(internal(e)),
    };
    drop(temp);
    let mut tx = state.pool.begin().await.map_err(internal)?;
    sqlx::query(
        "INSERT INTO photo_library(owner_id,root_key,path,checksum,original_name,captured,device,screenshot,added_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT(owner_id,root_key,path) DO UPDATE SET
            checksum=excluded.checksum, deleted_at=0,
            screenshot=CASE WHEN excluded.screenshot=1 THEN 1 ELSE photo_library.screenshot END,
            original_name=COALESCE(NULLIF(photo_library.original_name,''),excluded.original_name),
            captured=COALESCE(NULLIF(photo_library.captured,''),excluded.captured)",
    )
    .bind(user)
    .bind(&root)
    .bind(&path)
    .bind(hash)
    .bind(name)
    .bind(captured)
    .bind(device.trim())
    .bind(i64::from(options.screenshot.unwrap_or(false)))
    .bind(crate::state::now_ms())
    .execute(&mut *tx)
    .await
    .map_err(internal)?;
    if let Some((drop, lease, _)) = pending {
        lease.check()?;
        drop.record(&mut tx, user, &root, Some(&path)).await?;
    }
    tx.commit().await.map_err(internal)?;
    if let Some(dir) = target {
        member(&dir, &dest, &path, true).await?
    }
    let ready = analysis::inspect(&state, user, &root, &path, &dest, pending.is_none())
        .await
        .unwrap_or(false);
    drop(lock);
    Ok(Json(
        json!({"path":path,"duplicate":duplicate,"thumbnail_ready":ready}),
    ))
}
