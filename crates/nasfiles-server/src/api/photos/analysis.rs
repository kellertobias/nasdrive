//! Only explicitly imported or selected items are read. Face vectors never leave the server.
use super::*;
use crate::thumb::cache::{ThumbFormat, ThumbnailRequest};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore, time::timeout};

static LIMIT: Semaphore = Semaphore::const_new(2);
pub(super) fn available(state: &AppState) -> bool {
    !state.config.no_server_side_execution && std::env::var_os("NASDRIVE_FACE_MODELS").is_some()
}

pub(super) async fn metadata(file: &FsPath) -> Value {
    // Whitelist scalar tags. Do not copy comments, binary previews or serial numbers.
    let output = timeout(
        Duration::from_secs(8),
        Command::new("exiftool")
            .args([
                "-config",
                "",
                "-j",
                "-n",
                "-Software",
                "-CreatorTool",
                "-DigitalSourceType",
                "-UserComment",
                "-Description",
                "-ImageDescription",
                "-Make",
                "-Model",
                "-LensModel",
                "-ImageWidth",
                "-ImageHeight",
                "-FNumber",
                "-ISO",
                "-FocalLength",
                "-ExposureTime",
                "-DateTimeOriginal",
                "-GPSLatitude",
                "-GPSLongitude",
                "-Duration",
                "-FileType",
                "-VideoFrameRate",
                "-CreateDate",
            ])
            .arg(file)
            .kill_on_drop(true)
            .output(),
    )
    .await;
    if let Ok(Ok(out)) = output
        && out.status.success()
        && out.stdout.len() < 65536
        && let Ok(mut rows) = serde_json::from_slice::<Vec<Value>>(&out.stdout)
        && let Some(Value::Object(mut tags)) = rows.pop()
    {
        tags.remove("SourceFile");
        // Keep only a screenshot marker, never the free-form text itself.
        for key in ["UserComment", "Description", "ImageDescription"] {
            if let Some(Value::String(s)) = tags.remove(key)
                && s.trim().eq_ignore_ascii_case("screenshot")
            {
                tags.insert("Screenshot".into(), json!(1));
            }
        }
        tags.retain(|_, v| v.is_number() || v.as_str().is_some_and(|s| s.len() <= 256));
        return Value::Object(tags);
    }
    json!({})
}

#[derive(Deserialize)]
struct Detection {
    bounds: [f32; 4],
    embedding: Vec<f32>,
}

async fn detect(bytes: &[u8]) -> Result<Vec<Detection>, Status> {
    infer(bytes, include_str!("faces.py")).await
}
async fn infer<T: serde::de::DeserializeOwned>(bytes: &[u8], script: &str) -> Result<T, Status> {
    let models = std::env::var_os("NASDRIVE_FACE_MODELS").ok_or(Status::NOT_IMPLEMENTED)?;
    let mut child = Command::new("python3")
        .args(["-s", "-c", script])
        .arg(models)
        .env("PYTHONPATH", "/opt/nasdrive/python")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(internal)?;
    timeout(Duration::from_secs(20), async {
        child
            .stdin
            .take()
            .ok_or(Status::INTERNAL_SERVER_ERROR)?
            .write_all(bytes)
            .await
            .map_err(internal)?;
        let result = child.wait_with_output().await.map_err(internal)?;
        if !result.status.success() {
            return Err(Status::SERVICE_UNAVAILABLE);
        }
        serde_json::from_slice(&result.stdout).map_err(internal)
    })
    .await
    .map_err(|_| Status::GATEWAY_TIMEOUT)?
}

fn best_match<'a>(
    vector: &[f32],
    previous: &'a [(String, String, Vec<f32>)],
) -> Option<&'a (String, String, Vec<f32>)> {
    previous
        .iter()
        .filter_map(|row| {
            let score: f32 = vector.iter().zip(&row.2).map(|(a, b)| a * b).sum();
            (score >= 0.48).then_some((row, score))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|r| r.0)
}

async fn save_faces(
    state: &AppState,
    user: &str,
    root: &str,
    path: &str,
    faces: Vec<Detection>,
) -> Result<(), Status> {
    let mut tx = state.pool.begin().await.map_err(internal)?;
    if !faces.is_empty() {
        let previous=sqlx::query_as::<_,(String,String,String)>(
            "SELECT person,label,embedding FROM photo_faces WHERE owner_id=$1 AND root_key=$2 AND path<>$3"
        ).bind(user).bind(root).bind(path).fetch_all(&mut *tx).await.map_err(internal)?;
        let mut previous: Vec<(String, String, Vec<f32>)> = previous
            .into_iter()
            .filter_map(|(id, label, v)| Some((id, label, serde_json::from_str(&v).ok()?)))
            .collect();
        for face in faces {
            let id = uuid::Uuid::new_v4().to_string();
            let (person, label) = best_match(&face.embedding, &previous)
                .map(|r| (r.0.clone(), r.1.clone()))
                .unwrap_or_else(|| (id.clone(), String::new()));
            previous.retain(|row| row.0 != person);
            sqlx::query("INSERT INTO photo_faces(owner_id,root_key,path,face_id,person,label,bounds,embedding)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
                .bind(user).bind(root).bind(path).bind(id).bind(person).bind(label)
                .bind(json!(face.bounds).to_string()).bind(json!(face.embedding).to_string())
                .execute(&mut *tx).await.map_err(internal)?;
        }
    }
    sqlx::query(
        "UPDATE photo_library SET face_scan=1 WHERE owner_id=$1 AND root_key=$2 AND path=$3",
    )
    .bind(user)
    .bind(root)
    .bind(path)
    .execute(&mut *tx)
    .await
    .map_err(internal)?;
    tx.commit().await.map_err(internal)
}

// Group probable re-encodings as well as exact originals. Never auto-delete a match.
fn signature(bytes: &[u8]) -> Option<String> {
    let image = image::load_from_memory(bytes).ok()?;
    let pixels = image
        .resize_exact(9, 8, image::imageops::FilterType::Triangle)
        .into_luma8();
    let mut bits = 0_u64;
    for row in pixels.rows() {
        let mut row = row.map(|p| p[0]);
        let mut last = row.next()?;
        for next in row {
            bits = (bits << 1) | u64::from(last > next);
            last = next;
        }
    }
    if !(5..60).contains(&bits.count_ones()) {
        // Flat images have little edge information. Group equal previews
        // without treating every solid colour as the same image.
        return Some(format!(
            "flat:{}",
            hex::encode(Sha256::digest(image.to_rgba8().as_raw()))
        ));
    }
    Some(format!("{bits:016x}"))
}

async fn preview(
    state: &AppState,
    root: &str,
    path: &str,
    file: &FsPath,
) -> Option<crate::thumb::cache::Thumbnail> {
    if let Some(cache) = &state.thumb_cache {
        cache
            .get_or_generate(
                ThumbnailRequest {
                    source_path: file,
                    root_kind: if root == "~" { "home" } else { "common" },
                    root_key: root,
                    relative_path: path,
                    width: 480,
                    requested_format: Some(ThumbFormat::Jpeg),
                },
                &state.config,
            )
            .await
            .ok()
            .flatten()
    } else {
        None
    }
}

pub(super) async fn background(
    state: &AppState,
    owner: &str,
    root: &str,
    path: &str,
    file: &FsPath,
    missing_faces: bool,
) -> Result<(), Status> {
    let _permit = LIMIT
        .try_acquire()
        .map_err(|_| Status::SERVICE_UNAVAILABLE)?;
    let thumb = preview(state, root, path, file)
        .await
        .ok_or(Status::UNPROCESSABLE_ENTITY)?;
    let faces = if missing_faces {
        Some(detect(&thumb.bytes).await?)
    } else {
        None
    };
    let labels: Result<Vec<String>, _> = infer(&thumb.bytes, include_str!("classify.py")).await;
    // Keep model execution outside the catalogue lock. A manual scan may have won the race.
    let _guard = guard(owner, root).await;
    registered(state, owner, root, path).await?;
    if let Some(faces) = faces {
        let scanned: i64 = sqlx::query_scalar(
            "SELECT face_scan FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3",
        )
        .bind(owner)
        .bind(root)
        .bind(path)
        .fetch_one(&state.pool)
        .await
        .map_err(internal)?;
        if scanned == 0 {
            save_faces(state, owner, root, path, faces).await?;
        }
    }
    let labels = labels?.join(", ");
    sqlx::query("UPDATE photo_library SET content_labels=$1, next_analysis=0 WHERE owner_id=$2 AND root_key=$3 AND path=$4")
        .bind(if labels.is_empty() {" "} else {&labels}).bind(owner).bind(root).bind(path).execute(&state.pool).await.map_err(internal)?;
    Ok(())
}

pub(super) async fn inspect(
    state: &AppState,
    user: &str,
    root: &str,
    path: &str,
    file: &FsPath,
    scan: bool,
) -> Result<bool, Status> {
    let _permit = LIMIT.acquire().await.map_err(internal)?;
    let mut tags = if state.config.no_server_side_execution {
        json!({})
    } else {
        metadata(file).await
    };
    let previous: String = sqlx::query_scalar(
        "SELECT metadata FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3",
    )
    .bind(user)
    .bind(root)
    .bind(path)
    .fetch_one(&state.pool)
    .await
    .map_err(internal)?;
    if let Ok(existing) = serde_json::from_str::<Value>(&previous)
        && existing["_apple_location"] == true
    {
        for key in ["GPSLatitude", "GPSLongitude", "_apple_location"] {
            tags[key] = existing[key].clone();
        }
    }
    tags["_types"] = json!(1);
    let thumb = preview(state, root, path, file).await;
    let video = path.ends_with(".mp4") || path.ends_with(".mov");
    if let Some(t) = &thumb
        && !video
        && let Some(hash) = signature(&t.bytes)
    {
        tags["visual"] = json!(hash);
    }
    sqlx::query(
        "UPDATE photo_library SET metadata=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4",
    )
    .bind(tags.to_string())
    .bind(user)
    .bind(root)
    .bind(path)
    .execute(&state.pool)
    .await
    .map_err(internal)?;
    if scan && available(state) {
        let scanned = sqlx::query_scalar::<_, i64>(
            "SELECT face_scan FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3",
        )
        .bind(user)
        .bind(root)
        .bind(path)
        .fetch_one(&state.pool)
        .await
        .map_err(internal)?;
        if scanned == 0
            && let Some(t) = &thumb
        {
            save_faces(state, user, root, path, detect(&t.bytes).await?).await?;
        }
    }
    Ok(thumb.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uses_most_similar_person_or_creates_new_group() {
        let rows = vec![
            ("a".into(), String::new(), vec![1., 0.]),
            ("b".into(), String::new(), vec![0., 1.]),
        ];
        assert_eq!(best_match(&[0.6, 0.8], &rows).unwrap().0, "b");
        assert!(best_match(&[-1., 0.], &rows).is_none());
    }
}
