import hashlib
import json
from pathlib import Path

MANIFEST_NAME = "provider-model.json"


def inventory(directory: Path, *, required: tuple[str, ...] = ()) -> dict[str, str]:
    result = {}
    for path in sorted(directory.rglob("*")):
        relative = path.relative_to(directory)
        if not path.is_file() or path.name == MANIFEST_NAME:
            continue
        if any(part.startswith(".") for part in relative.parts):
            continue
        if path.is_symlink():
            raise ValueError("Model files must not be symlinks")
        digest = hashlib.sha256()
        with path.open("rb") as file:
            for chunk in iter(lambda: file.read(8 * 1024 * 1024), b""):
                digest.update(chunk)
        result[relative.as_posix()] = digest.hexdigest()
    if "config.json" not in result or not any(
        name.endswith((".safetensors", ".bin", ".pt", ".pth")) for name in result
    ):
        raise ValueError("Model configuration or weights are missing")
    if missing := sorted(set(required) - result.keys()):
        raise ValueError(f"Missing model files: {', '.join(missing)}")
    return result


def inventory_digest(files: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def verify_model(directory: Path, *, required: tuple[str, ...] = ()) -> str:
    manifest = json.loads((directory / MANIFEST_NAME).read_text(encoding="utf-8"))
    files = inventory(directory, required=required)
    if files != manifest["files"] or inventory_digest(files) != manifest["sha256"]:
        raise ValueError("Model inventory mismatch; use a new download directory")
    return manifest["sha256"]
