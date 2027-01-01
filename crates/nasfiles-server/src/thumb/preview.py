"""Decode the primary HEIF image or a reduced JPEG in a bounded subprocess."""
import sys
import resource

if sys.platform == "linux":
    resource.setrlimit(resource.RLIMIT_AS, (1536 << 20, 1536 << 20))
resource.setrlimit(resource.RLIMIT_CPU, (18, 19))

from PIL import Image, ImageOps

path, kind, output = sys.argv[1:4]
width, limit_x, limit_y, budget = map(int, sys.argv[4:])
if kind == "HEIF":
    import pillow_heif
    pillow_heif.options.DECODE_THREADS = 2
    pillow_heif.register_heif_opener(thumbnails=False, depth_images=False, aux_images=False)
elif kind != "JPEG":
    raise ValueError("unexpected format")

Image.MAX_IMAGE_PIXELS = 180_000_000
with Image.open(path, formats=[kind]) as image:
    w, h = image.size
    if w * h > Image.MAX_IMAGE_PIXELS or w > limit_x or h > limit_y:
        raise ValueError("image exceeds dimensions")
    if kind == "JPEG":
        # Pick an integer decoder scale before allocating any full image.
        factor = max(1, max(w, h) // width)
        image.draft("RGB", (max(1, w // factor), max(1, h // factor)))
    if image.width * image.height * 4 > budget:
        raise ValueError("image exceeds memory budget")
    image.thumbnail((width, width))
    thumb = ImageOps.exif_transpose(image).convert("RGB")
    thumb.info.clear()
    thumb.save(sys.stdout.buffer, format=output, quality=85)
