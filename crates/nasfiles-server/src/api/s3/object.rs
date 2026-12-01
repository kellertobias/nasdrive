use std::path::Path;

use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use tokio::io::AsyncWriteExt;

use crate::state::AppState;

use super::{auth::S3Principal, etag::compute_etag, resolve_bucket_path, xml};

pub fn xml_error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        [("content-type", "application/xml")],
        xml::error_xml(code, message),
    )
        .into_response()
}

// ---- List Objects ----

// @tour s3-api:110 ListObjectsV2 as a directory walk
// The bucket handler parses prefix, delimiter and a max-keys value clamped to 1000, then
// delegates here. `collect_objects` walks the tree from the resolved base path, deriving
// each key by stripping the base prefix and normalizing separators to forward slashes.
//
// A `/` delimiter turns a directory into a common prefix; any other delimiter recurses.
// Truncation is detected by deliberately overshooting the limit by one and then trimming.

pub async fn list_objects_inner(
    state: &AppState,
    principal: &S3Principal,
    bucket: &str,
    prefix: &str,
    delimiter: Option<&str>,
    max_keys: u32,
) -> Response {
    let base_path = match resolve_bucket_path(state, principal, bucket, false).await {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    let mut objects = Vec::new();
    let mut common_prefixes = Vec::new();

    collect_objects(
        &base_path,
        &base_path,
        prefix,
        delimiter,
        max_keys,
        &mut objects,
        &mut common_prefixes,
    )
    .await;

    let is_truncated = objects.len() > max_keys as usize;
    if is_truncated {
        objects.truncate(max_keys as usize);
    }

    let key_count = objects.len() as u32 + common_prefixes.len() as u32;
    let result = xml::ListObjectsV2Result {
        bucket: bucket.to_string(),
        prefix: prefix.to_string(),
        delimiter: delimiter.map(str::to_string),
        max_keys,
        is_truncated,
        key_count,
        objects,
        common_prefixes,
    };

    (
        StatusCode::OK,
        [("content-type", "application/xml")],
        xml::list_objects_v2_xml(&result),
    )
        .into_response()
}

pub async fn collect_objects(
    base_path: &Path,
    dir: &Path,
    prefix: &str,
    delimiter: Option<&str>,
    max_keys: u32,
    objects: &mut Vec<xml::S3Object>,
    common_prefixes: &mut Vec<String>,
) {
    if !dir.is_dir() {
        return;
    }
    let mut read_dir = match tokio::fs::read_dir(dir).await {
        Ok(rd) => rd,
        Err(_) => return,
    };

    while let Ok(Some(entry)) = read_dir.next_entry().await {
        if objects.len() > max_keys as usize {
            break;
        }
        let entry_path = entry.path();
        let rel_key = match entry_path.strip_prefix(base_path) {
            Ok(rel) => rel.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };

        if !prefix.is_empty() && !rel_key.starts_with(prefix) {
            continue;
        }

        let meta = match tokio::fs::metadata(&entry_path).await {
            Ok(m) => m,
            Err(_) => continue,
        };

        if meta.is_dir() {
            match delimiter {
                Some("/") => {
                    let cp = format!("{rel_key}/");
                    if !common_prefixes.contains(&cp) {
                        common_prefixes.push(cp);
                    }
                }
                _ => {
                    Box::pin(collect_objects(
                        base_path,
                        &entry_path,
                        prefix,
                        delimiter,
                        max_keys,
                        objects,
                        common_prefixes,
                    ))
                    .await;
                }
            }
        } else if meta.is_file() {
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let etag = compute_etag(&entry_path).await;
            objects.push(xml::S3Object {
                key: rel_key,
                size: meta.len(),
                last_modified: modified_ms,
                etag,
            });
        }
    }
}

// ---- HeadObject ----

pub async fn head_object_inner(
    state: &AppState,
    principal: &S3Principal,
    bucket: &str,
    key: &str,
) -> Response {
    let base_path = match resolve_bucket_path(state, principal, bucket, false).await {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    let file_path = match nasfiles_core::safe_path::resolve(&base_path, key) {
        Ok(p) => p,
        Err(_) => return s3_not_found(),
    };

    if !file_path.is_file() {
        return s3_not_found();
    }

    let meta = match tokio::fs::metadata(&file_path).await {
        Ok(m) => m,
        Err(_) => return s3_not_found(),
    };

    let etag = compute_etag(&file_path).await;
    let content_type = mime_guess::from_path(&file_path)
        .first_raw()
        .unwrap_or("application/octet-stream")
        .to_string();
    let last_modified =
        meta.modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|d| i64::try_from(d.as_secs()).ok())
            .and_then(|secs| time::OffsetDateTime::from_unix_timestamp(secs).ok())
            .and_then(|dt| {
                dt.format(time::macros::format_description!(
            "[weekday repr:short], [day] [month repr:short] [year] [hour]:[minute]:[second] GMT"
        )).ok()
            })
            .unwrap_or_default();

    (
        StatusCode::OK,
        [
            ("content-type".to_string(), content_type),
            ("content-length".to_string(), meta.len().to_string()),
            ("etag".to_string(), format!("\"{etag}\"")),
            ("last-modified".to_string(), last_modified),
            ("accept-ranges".to_string(), "bytes".to_string()),
        ],
        "",
    )
        .into_response()
}

// ---- GetObject ----

pub async fn get_object_inner(
    state: &AppState,
    principal: &S3Principal,
    bucket: &str,
    key: &str,
    headers: &HeaderMap,
) -> Response {
    let base_path = match resolve_bucket_path(state, principal, bucket, false).await {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    let file_path = match nasfiles_core::safe_path::resolve(&base_path, key) {
        Ok(p) => p,
        Err(_) => return s3_not_found(),
    };

    match crate::fs::stream::serve_file(&file_path, headers).await {
        Ok(resp) => resp,
        Err(crate::fs::stream::StreamError::NotFound) => s3_not_found(),
        Err(crate::fs::stream::StreamError::BadRange) => {
            (StatusCode::RANGE_NOT_SATISFIABLE, "invalid range").into_response()
        }
        Err(e) => xml_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "InternalError",
            &e.to_string(),
        ),
    }
}

// @tour comment Chunked payloads are accepted but not unwrapped
// This returns a hash only when the header is exactly 64 hex characters. Both the unsigned
// and the streaming sentinels return `None`, which disables the body-hash check in
// PutObject and UploadPart.
//
// Critically, when a client sends the streaming sentinel the body on the wire carries AWS
// chunked-transfer framing, and neither handler strips it — those bytes are written to disk
// verbatim. This is the sharpest S3-compatibility edge in the codebase.

/// The lowercase hex SHA-256 the client committed to in `x-amz-content-sha256`,
/// but only when it is a real digest. `UNSIGNED-PAYLOAD` and the streaming
/// sentinels (`STREAMING-AWS4-HMAC-SHA256-PAYLOAD`, …) are not literal body
/// hashes, so there is nothing to verify and we return `None`.
///
/// SigV4 signs this header value, so the signature binds the *claimed* hash —
/// but nothing binds the actual bytes unless we hash the body and compare. A
/// well-behaved client never sends a hash that disagrees with its body, so this
/// only ever rejects a tampered/forged write (e.g. a body swapped on a
/// TLS-terminating hop) and never breaks a legitimate upload.
pub(super) fn expected_payload_sha256(headers: &HeaderMap) -> Option<String> {
    let value = headers
        .get("x-amz-content-sha256")
        .and_then(|v| v.to_str().ok())?
        .trim();
    if value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(value.to_ascii_lowercase())
    } else {
        None
    }
}

// ---- PutObject ----

// @tour s3-api:120 PutObject: staged, hashed, then renamed
// Reads take the easy route — GetObject resolves a safe path and hands off to the shared
// file streamer, so it inherits Range support for free. Writes are harder.
//
// The key is pre-screened for NUL bytes, leading separators and `..` segments, parent
// directories are created, and only then does `safe_path::resolve_parent` do the
// authoritative containment and symlink check. The body streams into a temp file with a
// running size check and an optional SHA-256 accumulator, and is renamed into place only
// after the digest matches — so a partial object is never visible.

pub async fn put_object_inner(
    state: &AppState,
    principal: &S3Principal,
    bucket: &str,
    key: &str,
    req: axum::extract::Request,
) -> Response {
    let base_path = match resolve_bucket_path(state, principal, bucket, true).await {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    // @tour comment Two-stage path safety on the write path
    // `safe_path::resolve_parent` can only canonicalize a parent that already exists, but
    // S3 semantics require `PUT a/b/c.txt` to create the intermediate directories first.
    //
    // The resolution is to reject traversal syntax textually here, then create the
    // directories, then let `resolve_parent` perform the real containment check and its
    // symlink guard on the final component. `complete_multipart_upload_inner` repeats this
    // block verbatim — the duplication is intentional but fragile, and a change to one must
    // be mirrored in the other.

    // Pre-validate key before touching the filesystem. resolve_parent does the
    // full security check, but it requires the parent directory to exist first,
    // so we create it — safely, only after ruling out traversal sequences.
    if key.contains('\0')
        || key.starts_with('/')
        || key.starts_with('\\')
        || key.split('/').any(|c| c == "..")
    {
        return xml_error(StatusCode::BAD_REQUEST, "InvalidArgument", "invalid key");
    }
    if let Some(parent) = base_path.join(key).parent()
        && !parent.exists()
        && let Err(e) = tokio::fs::create_dir_all(parent).await
    {
        return xml_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "InternalError",
            &e.to_string(),
        );
    }

    // resolve_parent validates root containment, rejects symlinks at the final
    // component, and succeeds even when the target file does not yet exist.
    let file_path = match nasfiles_core::safe_path::resolve_parent(&base_path, key) {
        Ok(p) => p,
        Err(_) => return xml_error(StatusCode::BAD_REQUEST, "InvalidArgument", "invalid key"),
    };

    let filename = match file_path.file_name().and_then(|n| n.to_str()) {
        Some(n) => n.to_string(),
        None => return xml_error(StatusCode::BAD_REQUEST, "InvalidArgument", "invalid key"),
    };

    let max_size = state.config.max_upload_file_size;
    let temp_path = file_path
        .parent()
        .unwrap_or(Path::new("/tmp"))
        .join(format!(".s3upload-{}-{filename}", uuid::Uuid::new_v4()));

    let mut file = match tokio::fs::File::create(&temp_path).await {
        Ok(f) => f,
        Err(e) => {
            return xml_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "InternalError",
                &e.to_string(),
            );
        }
    };

    let expected_sha = expected_payload_sha256(req.headers());
    let mut hasher = expected_sha
        .as_ref()
        .map(|_| <sha2::Sha256 as sha2::Digest>::new());
    let mut body = req.into_body().into_data_stream();
    let mut written: u64 = 0;

    use futures_lite::StreamExt;
    while let Some(chunk) = body.next().await {
        match chunk {
            Ok(data) => {
                written += data.len() as u64;
                if written > max_size {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return xml_error(
                        StatusCode::BAD_REQUEST,
                        "EntityTooLarge",
                        "object exceeds maximum size",
                    );
                }
                if let Some(h) = hasher.as_mut() {
                    sha2::Digest::update(h, &data);
                }
                if let Err(e) = file.write_all(&data).await {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return xml_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "InternalError",
                        &e.to_string(),
                    );
                }
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&temp_path).await;
                return xml_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "InternalError",
                    &e.to_string(),
                );
            }
        }
    }

    if let Err(e) = file.flush().await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return xml_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "InternalError",
            &e.to_string(),
        );
    }

    // Reject the write if the body doesn't match the signed payload hash.
    if let (Some(expected), Some(h)) = (&expected_sha, hasher) {
        let actual = hex::encode(sha2::Digest::finalize(h));
        if actual != *expected {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return xml_error(
                StatusCode::BAD_REQUEST,
                "XAmzContentSHA256Mismatch",
                "the provided x-amz-content-sha256 does not match the computed hash of the request body",
            );
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o644);
        let _ = std::fs::set_permissions(&temp_path, perms);
    }

    if let Err(e) = tokio::fs::rename(&temp_path, &file_path).await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return xml_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "InternalError",
            &e.to_string(),
        );
    }

    let etag = compute_etag(&file_path).await;
    (
        StatusCode::OK,
        [
            ("etag".to_string(), format!("\"{etag}\"")),
            ("content-length".to_string(), "0".to_string()),
        ],
        "",
    )
        .into_response()
}

// ---- DeleteObject ----

pub async fn delete_object_inner(
    state: &AppState,
    principal: &S3Principal,
    bucket: &str,
    key: &str,
) -> Response {
    let base_path = match resolve_bucket_path(state, principal, bucket, true).await {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };

    let file_path = match nasfiles_core::safe_path::resolve(&base_path, key) {
        Ok(p) => p,
        Err(_) => return StatusCode::NO_CONTENT.into_response(),
    };

    if file_path.is_file() {
        let _ = tokio::fs::remove_file(&file_path).await;
    }

    StatusCode::NO_CONTENT.into_response()
}

fn s3_not_found() -> Response {
    xml_error(StatusCode::NOT_FOUND, "NoSuchKey", "no such object")
}
