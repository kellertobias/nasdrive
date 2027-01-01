//! Classify from the catalogue only. Opening a filter never reads originals.
use serde_json::Value;

pub(super) use crate::thumb::kind::raw_type;

pub(super) fn classify(path: &str, name: &str, tags: &Value, screenshot: bool) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or_default();
    if matches!(ext, "mov" | "mp4") {
        return "video";
    }
    let text = |key: &str| tags[key].as_str().unwrap_or_default().trim();
    if raw_type(ext).is_some() || raw_type(text("FileType")).is_some() {
        return "raw";
    }
    if screenshot || tags["Screenshot"] == 1 {
        return "screenshot";
    }
    let name = name.to_lowercase();
    let software = format!("{} {}", text("Software"), text("CreatorTool")).to_lowercase();
    // Editors often retain the camera EXIF of their input.
    if name.ends_with("-edited.png")
        || [
            "photoshop",
            "lightroom",
            "illustrator",
            "affinity",
            "gimp",
            "pixelmator",
            "capture one",
            "darktable",
            "canva",
            "figma",
            "procreate",
            "imagemagick",
            "stable diffusion",
            "midjourney",
            "dall-e",
            "comfyui",
            "firefly",
        ]
        .iter()
        .any(|s| software.contains(s))
        || text("DigitalSourceType")
            .to_lowercase()
            .contains("trainedalgorithmicmedia")
    {
        return "generated";
    }
    if software.contains("screenshot")
        || [
            "screenshot",
            "screen shot",
            "bildschirmfoto",
            "bildschirmaufnahme",
            "capture d’écran",
            "capture d'écran",
            "captura de pantalla",
        ]
        .iter()
        .any(|prefix| {
            name.starts_with(prefix)
                && name[prefix.len()..].starts_with(|ch: char| !ch.is_alphabetic())
        })
    {
        return "screenshot";
    }
    if [
        "Model",
        "LensModel",
        "ExposureTime",
        "FNumber",
        "FocalLength",
    ]
    .iter()
    .any(|k| tags[k].is_number() || !text(k).is_empty())
    {
        return "camera";
    }
    "other"
}

#[test]
fn media_categories() {
    use serde_json::json;
    let camera = json!({"Make":"Apple","Model":"iPhone 15"});
    assert_eq!(
        classify("a.heic", "IMG_0001.HEIC", &camera, false),
        "camera"
    );
    assert_eq!(
        classify(
            "a.png",
            "Screenshot 2026-01-03 at 14.10.32.png",
            &Value::Null,
            false
        ),
        "screenshot"
    );
    assert_eq!(
        classify(
            "a.png",
            "Bildschirmfoto 2025-01-02.png",
            &Value::Null,
            false
        ),
        "screenshot"
    );
    assert_eq!(
        classify("a.png", "IMG_0002.PNG", &camera, true),
        "screenshot"
    );
    assert_eq!(
        classify(
            "a.jpg",
            "export.jpg",
            &json!({"Model":"Nikon","CreatorTool":"Adobe Photoshop 26"}),
            false
        ),
        "generated"
    );
    assert_eq!(classify("a.dng", "a.dng", &camera, false), "raw");
    assert_eq!(
        classify("a.tiff", "a.NEF", &json!({"FileType":"NEF"}), false),
        "raw"
    );
    assert_eq!(classify("a.tiff", "a.tiff", &Value::Null, false), "other");
    assert_eq!(
        classify("a.png", "IMG_0003.png", &Value::Null, false),
        "other"
    );
    assert_eq!(classify("a.mov", "screenshot.mov", &camera, true), "video");
}
