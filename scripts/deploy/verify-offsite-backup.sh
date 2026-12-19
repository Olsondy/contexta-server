#!/usr/bin/env bash
set -euo pipefail

CONFIG_FILE="${CONTEXTA_BACKUP_CONFIG:-/etc/contexta/backup/offsite.env}"
snapshot="${1:-}"
if [[ ! "$snapshot" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; then
  printf 'Usage: verify-offsite-backup.sh YYYYMMDDTHHMMSSZ\n' >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$CONFIG_FILE"
: "${CONTEXTA_BACKUP_DESTINATION:?Set off-site destination}"
for command in rclone sha256sum jq; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required verification command is missing: %s\n' "$command" >&2
    exit 1
  }
done

temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
source_root="${CONTEXTA_BACKUP_DESTINATION%/}/$snapshot"
rclone copyto "$source_root/COMPLETE" "$temporary/COMPLETE"
[[ "$(<"$temporary/COMPLETE")" == "$snapshot" ]] || {
  printf 'Backup completion marker does not match.\n' >&2
  exit 1
}
rclone copy "$source_root/control" "$temporary/control"
(
  cd "$temporary/control"
  sha256sum --check manifest.sha256
)

verified=0
for environment in staging production; do
  while IFS=$'\t' read -r object_key expected_sha; do
    [[ -n "$object_key" && -n "$expected_sha" ]] || continue
    actual_sha="$(rclone cat "$source_root/media/$environment/$object_key" | sha256sum | cut -d' ' -f1)"
    if [[ "$actual_sha" != "$expected_sha" ]]; then
      printf 'Media hash mismatch for %s asset %s.\n' "$environment" "$object_key" >&2
      exit 1
    fi
    verified=$((verified + 1))
  done < <(jq -r '[.objectKey, .sha256] | @tsv' "$temporary/control/$environment-media.jsonl")
done

printf 'Verified backup %s: control artifacts and %d Audio Asset SHA-256 values match.\n' \
  "$snapshot" "$verified"
