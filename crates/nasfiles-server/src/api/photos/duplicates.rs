//! Perceptual hashes only nominate candidates. Recheck originals before trashing.
use super::*;
use std::collections::{HashMap, HashSet};
use std::time::UNIX_EPOCH;
use tokio::sync::Semaphore;

static COMPARISONS: Semaphore = Semaphore::const_new(1);

#[derive(Deserialize)]
pub struct Review {
    groups: Vec<Vec<String>>,
    #[serde(default)]
    clean: bool,
}

struct Original {
    path: String,
    checksum: String,
    file: PathBuf,
    size: u64,
    added: i64,
    png: bool,
}

impl Original {
    fn preference(&self) -> (std::cmp::Reverse<u64>, bool, i64, &str) {
        (
            std::cmp::Reverse(self.size),
            !self.png,
            self.added,
            &self.path,
        )
    }
}

// Compare every decoded sample, including transparency. Never infer identity
// from a thumbnail, a lossy perceptual hash, or a filename.
fn pixels(file: &FsPath, budget: u64) -> Option<String> {
    use image::{ImageDecoder, ImageFormat, ImageReader};
    let mut reader = ImageReader::open(file).ok()?.with_guessed_format().ok()?;
    if !matches!(
        reader.format()?,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP | ImageFormat::Bmp
    ) {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(budget);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > budget / 16 {
        return None;
    }
    let orientation = decoder.orientation().ok()?;
    let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    let pixels = image.into_rgba16();
    let mut hash = Sha256::new();
    hash.update(pixels.width().to_be_bytes());
    hash.update(pixels.height().to_be_bytes());
    let mut bytes = [0; 8192];
    for line in pixels.as_raw().chunks(4096) {
        for (pair, sample) in bytes.as_chunks_mut::<2>().0.iter_mut().zip(line) {
            pair.copy_from_slice(&sample.to_be_bytes());
        }
        hash.update(&bytes[..line.len() * 2]);
    }
    Some(hex::encode(hash.finalize()))
}

pub async fn review_duplicates(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
    Json(review): Json<Review>,
) -> Result<Json<Value>, Status> {
    let owner = policy::catalogue(&state.pool, &user.user_id, &root).await?;
    let base = if review.clean {
        writable(&state, &user, &root)?
    } else {
        resolve_root(&state.config, &user, &root, RequiredCap::Read)
            .map_err(|_| Status::FORBIDDEN)?
    };
    let base = fs::canonicalize(base).await.map_err(internal)?;
    let _slot = COMPARISONS
        .try_acquire()
        .map_err(|_| Status::SERVICE_UNAVAILABLE)?;
    let mut seen = HashSet::new();
    let mut matches = Vec::new();
    let mut remove = Vec::new();
    let mut skipped = 0;
    for group in review.groups {
        if group.len() < 2 {
            return Err(Status::BAD_REQUEST);
        }
        let mut originals = Vec::new();
        for path in group {
            if !seen.insert(path.clone()) || seen.len() > 5000 {
                return Err(Status::BAD_REQUEST);
            }
            let (checksum,added) = sqlx::query_as::<_,(String,i64)>("SELECT checksum,added_at FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND path=$3 AND deleted_at=0")
                .bind(&owner).bind(&root).bind(&path).fetch_optional(&state.pool).await.map_err(internal)?.ok_or(Status::NOT_FOUND)?;
            let file = original(&base, &path).await?;
            let metadata = fs::metadata(&file).await.map_err(internal)?;
            let added = if added != 0 {
                added
            } else {
                metadata
                    .created()
                    .or_else(|_| metadata.modified())
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |time| time.as_millis() as i64)
            };
            let actual = ingest::hash_file(&file, state.config.max_upload_file_size).await?;
            if checksum != actual {
                return Err(Status::CONFLICT);
            }
            originals.push(Original {
                png: path.ends_with(".png"),
                path,
                checksum,
                file,
                size: metadata.len(),
                added,
            });
        }
        let mut files: HashMap<String, Vec<Original>> = HashMap::new();
        for item in originals {
            files.entry(item.checksum.clone()).or_default().push(item);
        }
        let mut content: HashMap<String, Vec<Original>> = HashMap::new();
        let compare_pixels = files.len() > 1;
        for mut copies in files.into_values() {
            copies.sort_by(|a, b| a.added.cmp(&b.added).then_with(|| a.path.cmp(&b.path)));
            let first = copies.remove(0);
            for copy in copies {
                matches.push(json!({"keep":first.path,"other":copy.path,"exact":true}));
                remove.push(copy);
            }
            if compare_pixels {
                let file = first.file.clone();
                let budget = state
                    .config
                    .thumbnail_max_image_alloc
                    .min(512 * 1024 * 1024);
                let hash = tokio::task::spawn_blocking(move || pixels(&file, budget))
                    .await
                    .map_err(internal)?;
                if let Some(hash) = hash {
                    content.entry(hash).or_default().push(first);
                } else {
                    skipped += 1;
                }
            }
        }
        for mut copies in content.into_values() {
            copies.sort_by(|a, b| a.preference().cmp(&b.preference()));
            let first = copies.remove(0);
            for copy in copies {
                matches.push(json!({"keep":first.path,"other":copy.path,"exact":false}));
                remove.push(copy);
            }
        }
    }
    if review.clean {
        let _guard = guard(&owner, &root).await;
        let mut tx = state.pool.begin().await.map_err(internal)?;
        let now = crate::state::now_ms();
        for copy in &remove {
            let result = sqlx::query("UPDATE photo_library SET deleted_at=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4 AND checksum=$5 AND deleted_at=0")
                .bind(now).bind(&owner).bind(&root).bind(&copy.path).bind(&copy.checksum).execute(&mut *tx).await.map_err(internal)?;
            if result.rows_affected() != 1 {
                return Err(Status::CONFLICT);
            }
        }
        tx.commit().await.map_err(internal)?;
    }
    Ok(Json(json!({"matches":matches,"skipped":skipped})))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn original(path: &str, size: u64, added: i64) -> Original {
        Original {
            path: path.into(),
            checksum: String::new(),
            file: PathBuf::new(),
            size,
            added,
            png: path.ends_with(".png"),
        }
    }

    #[test]
    fn prefer_larger_file_then_png_then_older_copy() {
        let jpeg = original("a.jpg", 200, 1);
        let png = original("b.png", 200, 2);
        assert!(png.preference() < jpeg.preference());
        assert!(original("c.jpg", 201, 3).preference() < png.preference());
        assert!(original("d.png", 200, 1).preference() < png.preference());
    }

    #[test]
    fn compare_pixels_across_formats_and_distinguish_changed_samples() {
        let dir = tempfile::tempdir().unwrap();
        let jpeg = dir.path().join("photo.jpg");
        let png = dir.path().join("photo.png");
        let mut image = image::RgbImage::from_pixel(32, 32, image::Rgb([124, 75, 44]));
        image.save(&jpeg).unwrap();
        image = image::open(&jpeg).unwrap().to_rgb8();
        image.save(&png).unwrap();
        let first = pixels(&jpeg, 1 << 20).unwrap();
        assert_eq!(pixels(&png, 1 << 20).unwrap(), first);
        image.put_pixel(1, 1, image::Rgb([0, 0, 0]));
        image.save(&png).unwrap();
        assert_ne!(pixels(&png, 1 << 20).unwrap(), first);
    }
}
