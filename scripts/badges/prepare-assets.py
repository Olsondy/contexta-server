"""Offline artwork extraction and compressed PNG derivation (pinned Pillow and imagequant)."""
import hashlib
import io
import json
from pathlib import Path

import imagequant

from PIL import Image, ImageDraw, ImageOps, __version__ as pillow_version

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "resources/badges"
DERIVED = SOURCE / "derived"
SOURCES = [
    ("accountWelcome", "silver"),
    ("firstWordCompletion", "silver"),
    ("firstReviewSession", "silver"),
    ("firstDailyGoal", "silver"),
    ("firstCorrectedMistake", "silver"),
    ("thirtyWordsCompletion", "silver"),
    ("perfectWordGroup", "silver"),
    ("firstBuddyRedemption", "silver"),
    ("firstWordbookCompletion", "gold"),
    ("sevenPracticeDays", "gold"),
    ("maxAccountLevel", "gold"),
    ("yearlyMembershipActivated", "gold"),
]


def extract(original):
    """Remove near-white pixels connected to the canvas edge, not the paper."""
    rgb = original.convert("RGB")
    mask = Image.new("L", rgb.size)
    mask.putdata([255 if min(p) >= 220 and max(p) - min(p) <= 30 else 0
                  for p in rgb.get_flattened_data()])
    padded = ImageOps.expand(mask, border=1, fill=255)
    ImageDraw.floodfill(padded, (0, 0), 128, thresh=0)
    exterior = padded.crop((1, 1, rgb.width + 1, rgb.height + 1))
    alpha = exterior.point(lambda value: 0 if value == 128 else 255)
    rgba = rgb.convert("RGBA")
    rgba.putalpha(alpha)
    bounds = alpha.getbbox()
    if bounds is None:
        raise ValueError("Artwork is empty")
    artwork = rgba.crop(bounds)
    artwork.thumbnail((480, 480), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (512, 512))
    canvas.paste(artwork, ((512 - artwork.width) // 2, (512 - artwork.height) // 2))
    return canvas


def png_bytes(image):
    output = io.BytesIO()
    image.save(output, format="PNG", optimize=True, compress_level=9)
    return output.getvalue()


def main():
    assets = []
    for badge_id, material in SOURCES:
        source = SOURCE / material / f"{badge_id}.jpeg"
        with Image.open(source) as original:
            color = extract(original)
        for colors in (128, 96, 64, 48, 32):
            candidate = imagequant.quantize_pil_image(
                color, dithering_level=0, max_colors=colors)
            if len(png_bytes(candidate)) <= 95000:
                color = candidate
                break
        else:
            raise ValueError(f"Color exceeds size budget: {badge_id}")
        rgba = color.convert("RGBA")
        # Rec.601 first, then a bounded grayscale palette. Reattach color alpha
        # exactly so neither quantization nor palette merging alters the silhouette.
        luma = ImageOps.grayscale(rgba)
        for step in (2, 3, 4, 5, 6, 8, 10, 12, 16):
            reduced = luma.point(lambda value: min(255, round(value / step) * step))
            pairs = list(zip(reduced.get_flattened_data(), rgba.getchannel("A").get_flattened_data()))
            palette = list(dict.fromkeys(pairs))
            if len(palette) > 256:
                continue
            lookup = {value: i for i, value in enumerate(palette)}
            gray = Image.new("P", rgba.size)
            gray.putdata([lookup[value] for value in pairs])
            gray.putpalette([channel for value, alpha in palette
                             for channel in (value, value, value, alpha)], rawmode="RGBA")
            if len(png_bytes(gray)) <= 55000:
                break
        else:
            raise ValueError(f"Grayscale exceeds size budget: {badge_id}")
        destination = DERIVED / badge_id
        destination.mkdir(parents=True, exist_ok=True)
        files = {}
        for name, pixels in [("color.png", color), ("grayscale.png", gray)]:
            raw = png_bytes(pixels)
            (destination / name).write_bytes(raw)
            files[name] = {"sha256": hashlib.sha256(raw).hexdigest(), "bytes": len(raw)}
        assets.append({
            "badgeId": badge_id, "material": material,
            "source": source.relative_to(SOURCE).as_posix(),
            "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "width": 512, "height": 512, "format": "image/png", "files": files,
        })
        print(badge_id, {name: value["bytes"] for name, value in files.items()})
    manifest = {"generator": f"Pillow/{pillow_version}; edge-white-220-30; contain-480; LANCZOS; imagequant/1.1.6-palette-budget95000-no-dither; Rec.601-uniform-step2to16-budget55000-exact-alpha; PNG-optimize-9", "assets": assets}
    (DERIVED / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Prepared {len(assets)} badge image pairs")


if __name__ == "__main__":
    main()
