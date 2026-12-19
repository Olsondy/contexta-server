#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
CONFIG_FILE="${CONTEXTA_BACKUP_CONFIG:-/etc/contexta/backup/offsite.env}"

if [[ "$(id -un)" != contexta ]]; then
  printf 'Run off-site backup as the dedicated contexta user.\n' >&2
  exit 1
fi
if [[ ! -r "$CONFIG_FILE" ]]; then
  printf 'Missing private backup configuration: %s\n' "$CONFIG_FILE" >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$CONFIG_FILE"
: "${CONTEXTA_BACKUP_STAGING_MEDIA_SOURCE:?Set staging media source}"
: "${CONTEXTA_BACKUP_PRODUCTION_MEDIA_SOURCE:?Set production media source}"
: "${CONTEXTA_BACKUP_DESTINATION:?Set off-site destination}"
: "${CONTEXTA_BACKUP_AGE_RECIPIENT:?Set offline age recipient}"

for remote in \
  "$CONTEXTA_BACKUP_STAGING_MEDIA_SOURCE" \
  "$CONTEXTA_BACKUP_PRODUCTION_MEDIA_SOURCE" \
  "$CONTEXTA_BACKUP_DESTINATION"; do
  if [[ ! "$remote" =~ ^[A-Za-z0-9._-]+: ]]; then
    printf 'Backup paths must use named rclone remotes, not local filesystem paths.\n' >&2
    exit 1
  fi
done

for command in podman rclone age sha256sum tar; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required backup command is missing: %s\n' "$command" >&2
    exit 1
  }
done

snapshot="$(date -u +%Y%m%dT%H%M%SZ)"
temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
destination="${CONTEXTA_BACKUP_DESTINATION%/}/$snapshot"

dump_database() {
  local environment="$1"
  podman exec contexta-postgres sh -ceu \
    'export PGPASSWORD="$(cat /run/secrets/postgres-admin-password)"; exec pg_dump --format=custom --no-owner --no-privileges --username=contexta_postgres_admin --dbname="$1"' \
    sh "contexta_$environment" > "$temporary/$environment.pgdump"
}

inventory_media() {
  local environment="$1"
  local release_env="/etc/contexta/$environment/release.env"
  [[ -s "$release_env" ]] || {
    printf 'No deployed Application Release for %s.\n' "$environment" >&2
    exit 1
  }
  podman compose --env-file "$release_env" \
    -f "$DEPLOY_ROOT/compose/$environment.yml" \
    --profile operations run --rm --no-deps storage-ops \
    node dist/ops/storage/maintenance.js inventory > "$temporary/$environment-media.jsonl"
}

for environment in staging production; do
  source_variable="CONTEXTA_BACKUP_${environment^^}_MEDIA_SOURCE"
  source_remote="${!source_variable}"
  # Copy twice around the database inventory so objects committed during the first pass are included.
  rclone copy "$source_remote" "$destination/media/$environment" --immutable --metadata
  dump_database "$environment"
  inventory_media "$environment"
  rclone copy "$source_remote" "$destination/media/$environment" --immutable --metadata
done

tar -C / -cf - etc/contexta/infra etc/contexta/staging etc/contexta/production \
  etc/contexta/backup home/contexta/.config/rclone/rclone.conf \
  | age -r "$CONTEXTA_BACKUP_AGE_RECIPIENT" -o "$temporary/contexta-config.tar.age"
(
  cd "$temporary"
  sha256sum staging.pgdump production.pgdump \
    staging-media.jsonl production-media.jsonl contexta-config.tar.age > manifest.sha256
)

for artifact in manifest.sha256 staging.pgdump production.pgdump \
  staging-media.jsonl production-media.jsonl contexta-config.tar.age; do
  rclone copyto "$temporary/$artifact" "$destination/control/$artifact" --immutable
done
printf '%s\n' "$snapshot" > "$temporary/COMPLETE"
rclone copyto "$temporary/COMPLETE" "$destination/COMPLETE" --immutable

printf 'Off-site backup %s completed; run verify-offsite-backup.sh before accepting it.\n' "$snapshot"
