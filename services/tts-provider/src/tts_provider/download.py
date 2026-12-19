import argparse
import json
import os
from datetime import UTC, datetime
from pathlib import Path

from tts_provider.config import (
    QWEN_BASE,
    QWEN_CUSTOM_VOICE,
    QWEN_VOICE_DESIGN,
    ModelSettings,
)
from tts_provider.model_files import MANIFEST_NAME, inventory, inventory_digest, verify_model

# CLI name -> ModelScope repository.
MODELS = {
    "voxcpm2": "OpenBMB/VoxCPM2",
    "qwen3-custom-voice": f"Qwen/{QWEN_CUSTOM_VOICE}",
    "qwen3-base": f"Qwen/{QWEN_BASE}",
    "qwen3-voice-design": f"Qwen/{QWEN_VOICE_DESIGN}",
}


def target_directory(model: str, settings: ModelSettings) -> Path:
    if model == "voxcpm2":
        return settings.voxcpm_model_dir
    return settings.qwen_model_root_dir / MODELS[model].split("/")[1]


def write_manifest(directory: Path, model: str, revision: str) -> str:
    files = inventory(directory)
    manifest = {
        "model": MODELS[model],
        "source": "modelscope",
        "requestedRevision": revision,
        "downloadedAt": datetime.now(UTC).isoformat(),
        "sha256": inventory_digest(files),
        "files": files,
    }
    (directory / MANIFEST_NAME).write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return manifest["sha256"]


def main() -> None:
    parser = argparse.ArgumentParser(description="Download a TTS model through ModelScope")
    parser.add_argument("--model", choices=sorted(MODELS), default="voxcpm2")
    parser.add_argument(
        "--model-dir", type=Path, help="Override the configured directory for this model"
    )
    parser.add_argument("--revision", default="master")
    parser.add_argument(
        "--adopt",
        action="store_true",
        help="Record the files of a directory downloaded outside this tool",
    )
    args = parser.parse_args()
    settings = ModelSettings()
    target = (
        ModelSettings(voxcpm_model_dir=args.model_dir).voxcpm_model_dir
        if args.model_dir
        else target_directory(args.model, settings)
    )
    if target.exists():
        if args.adopt and not (target / MANIFEST_NAME).is_file():
            # The operator vouches for these files; later starts verify against them.
            print(f"Adopted model: {target} ({write_manifest(target, args.model, 'adopted')})")
            return
        print(f"Existing verified model: {target} ({verify_model(target)})")
        return
    if args.adopt:
        raise SystemExit(f"Nothing to adopt; directory does not exist: {target}")

    # Select the domestic endpoint explicitly and keep progress output compact.
    os.environ.setdefault("MODELSCOPE_ENDPOINT", "https://modelscope.cn")
    os.environ.setdefault("TQDM_DISABLE", "1")
    from modelscope import snapshot_download

    # A sibling staging directory permits interrupted downloads to resume.
    # No existing model is overwritten or recursively deleted.
    staging = target.with_name(f".{target.name}.download")
    staging.mkdir(parents=True, exist_ok=True)
    snapshot_download(
        MODELS[args.model],
        revision=args.revision,
        local_dir=str(staging),
        cache_dir=str(staging / ".cache"),
    )
    digest = write_manifest(staging, args.model, args.revision)
    staging.rename(target)
    print(f"Model saved: {target}\nModel SHA-256: {digest}")


if __name__ == "__main__":
    main()
