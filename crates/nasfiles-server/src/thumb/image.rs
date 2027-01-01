use std::io::Cursor;
use std::path::Path;

use super::cache::ThumbError;
use super::cache::ThumbFormat;

pub fn panorama_limit(limit: u32) -> u32 {
    // Honour smaller administrator limits. Only the reduced JPEG decoder
    // accepts wide panoramas beyond the usual 20k default.
    if limit == 20_000 { 32_768 } else { limit }
}

pub async fn reduced(
    path: &Path,
    heif: bool,
    width: u32,
    format: ThumbFormat,
    max_width: u32,
    max_height: u32,
    budget: u64,
) -> Result<Option<Vec<u8>>, ThumbError> {
    let mut cmd = tokio::process::Command::new("python3");
    cmd.env("PYTHONPATH", "/opt/nasdrive/python")
        .args(["-s", "-c", include_str!("preview.py")])
        .arg(path)
        .arg(if heif { "HEIF" } else { "JPEG" })
        .arg(format.as_key().to_ascii_uppercase())
        .arg(width.to_string())
        .arg(
            if heif {
                max_width
            } else {
                panorama_limit(max_width)
            }
            .to_string(),
        )
        .arg(
            if heif {
                max_height
            } else {
                panorama_limit(max_height)
            }
            .to_string(),
        )
        .arg(budget.to_string());
    let result = super::process::output_with_timeout(
        cmd,
        std::time::Duration::from_secs(22),
        "reduced image decoder",
        path,
    )
    .await?;
    Ok(result
        .filter(|out| out.status.success() && !out.stdout.is_empty())
        .map(|out| out.stdout))
}

/// Generate a JPEG thumbnail from an image file.
///
/// Decodes the image, resizes to `width` px (preserving aspect ratio),
/// and encodes as JPEG quality 80.
///
/// Runs in `spawn_blocking` to avoid blocking the async runtime.
pub async fn generate(
    source_path: &Path,
    width: u32,
    format: ThumbFormat,
    max_image_width: u32,
    max_image_height: u32,
    max_alloc: u64,
) -> Result<Option<Vec<u8>>, ThumbError> {
    let path = source_path.to_path_buf();

    let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ThumbError> {
        let mut reader =
            ::image::ImageReader::open(&path).map_err(|e| ThumbError::Image(e.to_string()))?;
        let mut limits = ::image::Limits::default();
        limits.max_image_width = Some(max_image_width);
        limits.max_image_height = Some(max_image_height);
        limits.max_alloc = Some(max_alloc);
        reader.limits(limits);
        use ::image::ImageDecoder;
        let mut decoder = reader
            .into_decoder()
            .map_err(|e| ThumbError::Image(e.to_string()))?;
        let orientation = decoder.orientation().ok();
        let mut img = ::image::DynamicImage::from_decoder(decoder)
            .map_err(|e| ThumbError::Image(e.to_string()))?;
        if let Some(orientation) = orientation {
            img.apply_orientation(orientation);
        }

        resize_and_encode(img, width, format)
    })
    .await
    .map_err(|e| ThumbError::Image(format!("task join error: {e}")))?;

    result.map(Some)
}

pub async fn generate_from_bytes(
    bytes: Vec<u8>,
    width: u32,
    max_image_width: u32,
    max_image_height: u32,
    max_alloc: u64,
) -> Result<Option<Vec<u8>>, ThumbError> {
    let result = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ThumbError> {
        let cursor = Cursor::new(bytes);
        let mut reader = ::image::ImageReader::new(cursor)
            .with_guessed_format()
            .map_err(|e| ThumbError::Image(format!("failed to guess image format: {e}")))?;
        let mut limits = ::image::Limits::default();
        limits.max_image_width = Some(max_image_width);
        limits.max_image_height = Some(max_image_height);
        limits.max_alloc = Some(max_alloc);
        reader.limits(limits);
        let img = reader
            .decode()
            .map_err(|e| ThumbError::Image(e.to_string()))?;

        resize_and_encode(img, width, ThumbFormat::Jpeg)
    })
    .await
    .map_err(|e| ThumbError::Image(format!("task join error: {e}")))?;

    result.map(Some)
}

fn resize_and_encode(
    img: ::image::DynamicImage,
    width: u32,
    format: ThumbFormat,
) -> Result<Vec<u8>, ThumbError> {
    let thumb = img.thumbnail(width, width);
    let mut buf = Cursor::new(Vec::new());
    let output = match format {
        ThumbFormat::Jpeg => ::image::DynamicImage::ImageRgb8(thumb.to_rgb8()),
        ThumbFormat::Png => ::image::DynamicImage::ImageRgba8(thumb.to_rgba8()),
    };
    let image_format = match format {
        ThumbFormat::Jpeg => ::image::ImageFormat::Jpeg,
        ThumbFormat::Png => ::image::ImageFormat::Png,
    };
    output
        .write_to(&mut buf, image_format)
        .map_err(|e| ThumbError::Image(e.to_string()))?;
    Ok(buf.into_inner())
}

/// Convert only inside the private scratch directory. libheif may output a
/// numbered sequence for multi-image containers.
pub async fn heif(
    path: &Path,
    width: u32,
    config: &crate::config::AppConfig,
) -> Result<Option<Vec<u8>>, ThumbError> {
    if let Some(bytes) = reduced(
        path,
        true,
        width,
        ThumbFormat::Jpeg,
        config.thumbnail_max_image_width,
        config.thumbnail_max_image_height,
        config.thumbnail_max_image_alloc,
    )
    .await?
    {
        return Ok(Some(bytes));
    }
    let dir = tempfile::tempdir().map_err(|e| ThumbError::Io(e.to_string()))?;
    let out = dir.path().join("frame.jpg");
    // Current FFmpeg handles HEIF grids. Older runtimes use libheif below.
    let mut ffmpeg = tokio::process::Command::new("ffmpeg");
    ffmpeg
        .args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-max_pixels",
            &((config.thumbnail_max_image_width as u64)
                * (config.thumbnail_max_image_height as u64))
                .to_string(),
            "-i",
        ])
        .arg(path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            &format!("scale={width}:{width}:force_original_aspect_ratio=decrease"),
        ])
        .arg(&out);
    if let Some(result) = super::process::output_with_timeout(
        ffmpeg,
        std::time::Duration::from_secs(15),
        "ffmpeg",
        path,
    )
    .await?
        && result.status.success()
        && out.is_file()
    {
        return generate(
            &out,
            width,
            ThumbFormat::Jpeg,
            config.thumbnail_max_image_width,
            config.thumbnail_max_image_height,
            config.thumbnail_max_image_alloc,
        )
        .await;
    }
    let out = dir.path().join("converted.jpg");
    let mut cmd = tokio::process::Command::new("heif-convert");
    cmd.arg(path).arg(&out);
    let Some(result) = super::process::output_with_timeout(
        cmd,
        std::time::Duration::from_secs(20),
        "heif-convert",
        path,
    )
    .await?
    else {
        return Ok(None);
    };
    if !result.status.success() {
        return Ok(None);
    }
    let first = if out.exists() {
        out
    } else {
        dir.path().join("converted-1.jpg")
    };
    generate(
        &first,
        width,
        ThumbFormat::Jpeg,
        config.thumbnail_max_image_width,
        config.thumbnail_max_image_height,
        config.thumbnail_max_image_alloc,
    )
    .await
}
