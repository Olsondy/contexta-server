#!/usr/bin/env python3
"""Publish the twenty versioned avatar sources on the Garage host."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys

source = Path(sys.argv[1])
files = [source / f"anonymous-avatar-{index:02}.webp" for index in range(1, 21)]
if any(not path.is_file() for path in files):
    raise SystemExit("Expected all twenty avatar source files")

credentials = {}
for line in Path("/etc/contexta/infra/garage/keys/public-assets.txt").read_text().splitlines():
    if ":" in line:
        key, value = line.split(":", 1)
        credentials[key.strip()] = value.strip()

env = os.environ | {
    "RCLONE_CONFIG_AVATARS_TYPE": "s3",
    "RCLONE_CONFIG_AVATARS_PROVIDER": "Other",
    "RCLONE_CONFIG_AVATARS_ACCESS_KEY_ID": credentials["Key ID"],
    "RCLONE_CONFIG_AVATARS_SECRET_ACCESS_KEY": credentials["Secret key"],
    "RCLONE_CONFIG_AVATARS_ENDPOINT": "http://127.0.0.1:3900",
    "RCLONE_CONFIG_AVATARS_REGION": "garage",
    "RCLONE_CONFIG_AVATARS_FORCE_PATH_STYLE": "true",
}
target = "avatars:public-assets/avatars/v1"


def rclone(*args):
    return subprocess.run(
        ["rclone", "--config", "/dev/null", *args],
        env=env, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
    ).stdout


existing = set(rclone("lsf", target, "--files-only").decode().splitlines())
for path in files:
    if path.name in existing:
        if rclone("cat", f"{target}/{path.name}") != path.read_bytes():
            raise SystemExit(f"Refusing to replace existing versioned object: {path.name}")

rclone("copy", str(source), target, "--immutable", "--include", "anonymous-avatar-??.webp")
for path in files:
    content = rclone("cat", f"{target}/{path.name}")
    if content != path.read_bytes():
        raise SystemExit(f"Uploaded object differs from source: {path.name}")
    print(f"{hashlib.sha256(content).hexdigest()}  avatars/v1/{path.name}")
print("Verified all twenty Garage objects")
