#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -un)" != contexta ]]; then
  printf 'Run this script as the dedicated contexta user.\n' >&2
  exit 1
fi

CREDENTIALS_DIR=/etc/contexta/infra/garage/keys
credentials_file="$CREDENTIALS_DIR/public-assets.txt"

garage() {
  podman exec contexta-garage /garage "$@"
}

if ! garage bucket info public-assets >/dev/null 2>&1; then
  garage bucket create public-assets >/dev/null
fi
if ! garage key info contexta-public-assets >/dev/null 2>&1; then
  umask 077
  garage key create contexta-public-assets > "$credentials_file"
fi
if [[ ! -s "$credentials_file" ]]; then
  printf 'Public asset key exists but its secret file is missing: %s\n' "$credentials_file" >&2
  exit 1
fi
chmod 600 "$credentials_file"
garage bucket allow --read --write public-assets --key contexta-public-assets >/dev/null
garage bucket website --allow public-assets >/dev/null
printf 'public-assets is ready; authenticated WebUI uses its dedicated read/write key.\n'
