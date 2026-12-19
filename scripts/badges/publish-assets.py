"""Publish prepared badge PNGs and verify their provenance using only the standard library."""
import argparse
import hashlib
import json
import re
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "resources/badges"
PUBLIC = ROOT / "public/badge-assets"
FIXTURE = ROOT / "docs/api/fixtures/badge-assets"
INDEX = ROOT / "src/modules/badge-assets/registry.generated.json"
BADGES = {
    "accountWelcome": "silver", "firstWordCompletion": "silver",
    "firstReviewSession": "silver", "firstDailyGoal": "silver",
    "firstCorrectedMistake": "silver", "thirtyWordsCompletion": "silver",
    "perfectWordGroup": "silver", "firstBuddyRedemption": "silver",
    "firstWordbookCompletion": "gold", "sevenPracticeDays": "gold",
    "maxAccountLevel": "gold", "yearlyMembershipActivated": "gold",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def png_pixels(raw):
    """Validate PNG chunks and decode indexed/RGBA pixels without image libraries."""
    require(raw[:8] == b"\x89PNG\r\n\x1a\n", "Invalid PNG")
    offset, compressed, palette, transparency = 8, bytearray(), b"", b""
    chunks = []
    while offset < len(raw):
        length = struct.unpack(">I", raw[offset:offset + 4])[0]
        kind = raw[offset + 4:offset + 8]
        data = raw[offset + 8:offset + 8 + length]
        crc = raw[offset + 8 + length:offset + 12 + length]
        require(len(crc) == 4 and zlib.crc32(kind + data) == struct.unpack(">I", crc)[0], "Invalid PNG CRC")
        chunks.append(kind)
        if kind == b"IHDR":
            width, height, depth, color_type, compression, filtering, interlace = struct.unpack(">IIBBBBB", data)
            require((width, height, depth) == (512, 512, 8) and color_type in (3, 6), "Expected 512px transparent PNG")
            require((compression, filtering, interlace) == (0, 0, 0), "Unsupported PNG encoding")
        elif kind == b"PLTE":
            palette = data
        elif kind == b"tRNS":
            transparency = data
        elif kind == b"IDAT":
            compressed.extend(data)
        offset += 12 + length
    require(chunks[0] == b"IHDR" and chunks[-1] == b"IEND", "Incomplete PNG")
    if color_type == 3:
        require(palette and transparency and min(transparency) == 0, "Indexed PNG lacks transparency")
    channels = 4 if color_type == 6 else 1
    stride = width * channels
    decoded = zlib.decompress(compressed)
    require(len(decoded) == height * (stride + 1), "Invalid PNG pixel length")
    previous = bytearray(stride)
    pixels = bytearray()
    for y in range(height):
        start = y * (stride + 1)
        filter_type = decoded[start]
        require(filter_type <= 4, "Invalid PNG filter")
        row = bytearray(decoded[start + 1:start + stride + 1])
        for x in range(stride):
            left = row[x - channels] if x >= channels else 0
            up = previous[x]
            corner = previous[x - channels] if x >= channels else 0
            prediction = left + up - corner
            distances = (abs(prediction - left), abs(prediction - up), abs(prediction - corner))
            paeth = (left, up, corner)[distances.index(min(distances))]
            row[x] = (row[x] + (0, left, up, (left + up) // 2, paeth)[filter_type]) & 255
        if color_type == 6:
            pixels.extend(row)
        else:
            for index in row:
                require(index * 3 + 3 <= len(palette), "Invalid palette index")
                pixels.extend(palette[index * 3:index * 3 + 3])
                pixels.append(transparency[index] if index < len(transparency) else 255)
        previous = row
    require(0 in pixels[3::4] and 255 in pixels[3::4], "PNG must contain transparent and opaque pixels")
    return pixels


def write_or_check(path, content, check):
    if path.exists():
        require(path.read_bytes() == content, f"Immutable asset changed: {path}")
        return
    require(not check, f"Missing published asset: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)


def publish(check=False):
    manifest = json.loads((SOURCE / "derived/manifest.json").read_text())
    entries = []
    seen = set()
    for asset in manifest["assets"]:
        badge_id = asset["badgeId"]
        require(bool(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9]*", badge_id)), "Invalid badge ID")
        require(badge_id not in seen, f"Duplicate badge: {badge_id}")
        seen.add(badge_id)
        require(BADGES.get(badge_id) == asset["material"], "Invalid badge or material")
        source = Path(asset["source"])
        require(not source.is_absolute() and ".." not in source.parts, "Unsafe source path")
        require(source.parts[0] == asset["material"], "Source material mismatch")
        require(hashlib.sha256((SOURCE / source).read_bytes()).hexdigest() == asset["sourceSha256"], "Source image changed; prepare again")
        digest = hashlib.sha256(json.dumps({"generator": manifest["generator"], **asset}, sort_keys=True).encode())
        images = {}
        decoded = {}
        require(set(asset["files"]) == {"color.png", "grayscale.png"}, "Incomplete image pair")
        for name in ("color.png", "grayscale.png"):
            raw = (SOURCE / "derived" / badge_id / name).read_bytes()
            require(raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) > 33, "Invalid PNG")
            width, height, depth, color_type = struct.unpack(">IIBB", raw[16:26])
            require((width, height, depth) == (512, 512, 8) and color_type in (3, 6), "Expected 512px transparent PNG")
            require(len(raw) <= (95000 if name == "color.png" else 55000), "Image exceeds compressed size budget")
            decoded[name] = png_pixels(raw)
            require((asset["width"], asset["height"], asset["format"]) == (width, height, "image/png"), "Image metadata mismatch")
            require(len(raw) == asset["files"][name]["bytes"], "Image size mismatch")
            require(hashlib.sha256(raw).hexdigest() == asset["files"][name]["sha256"], "Image hash mismatch")
            digest.update(name.encode())
            digest.update(raw)
            images[name] = raw
        color, gray = decoded["color.png"], decoded["grayscale.png"]
        require(color[3::4] == gray[3::4], "Grayscale alpha changed")
        for i in range(0, len(gray), 4):
            require(gray[i] == gray[i + 1] == gray[i + 2], "Grayscale contains color")
            luma = (299 * color[i] + 587 * color[i + 1] + 114 * color[i + 2] + 500) // 1000
            require(not gray[i + 3] or abs(gray[i] - luma) <= 8, "Grayscale differs from quantized Rec.601")
        version = digest.hexdigest()[:16]
        for name, raw in images.items():
            write_or_check(PUBLIC / badge_id / version / name, raw, check)
            write_or_check(FIXTURE / badge_id / version / name, raw, check)
        entries.append({
            "badgeId": badge_id, "material": asset["material"], "version": version,
            "width": 512, "height": 512, "format": "image/png",
            "color": "color.png", "grayscale": "grayscale.png",
        })
    require(seen == set(BADGES), "Expected twelve registered badge image pairs")
    content = (json.dumps({"assets": entries}, ensure_ascii=False, indent=2) + "\n").encode()
    if check:
        require(INDEX.is_file() and INDEX.read_bytes() == content, "Stale badge asset registry")
    else:
        INDEX.parent.mkdir(parents=True, exist_ok=True)
        INDEX.write_bytes(content)
    print(f"{'Checked' if check else 'Published'} {len(entries)} badge image pairs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    publish(args.check)
