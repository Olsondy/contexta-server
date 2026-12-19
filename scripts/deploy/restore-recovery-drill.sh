#!/usr/bin/env bash
set -euo pipefail

CONFIG_FILE="${CONTEXTA_BACKUP_CONFIG:-/etc/contexta/backup/offsite.env}"
snapshot="${1:-}"
environment="${2:-}"
confirmation="${3:-}"
if [[ ! "$snapshot" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] \
  || [[ ! "$environment" =~ ^(staging|production)$ ]] \
  || [[ "$confirmation" != '--confirm=RESTORE_TO_EMPTY_RECOVERY_TARGET' ]]; then
  printf 'Usage: restore-recovery-drill.sh SNAPSHOT staging|production --confirm=RESTORE_TO_EMPTY_RECOVERY_TARGET\n' >&2
  exit 1
fi
# shellcheck disable=SC1090
source "$CONFIG_FILE"
: "${CONTEXTA_BACKUP_DESTINATION:?Set off-site destination}"
: "${CONTEXTA_RECOVERY_DATABASE_URL:?Set an empty, disposable recovery database}"
: "${CONTEXTA_RECOVERY_RUNTIME_ENV:?Set a recovery-only runtime env file}"
: "${CONTEXTA_RECOVERY_APPLICATION_IMAGE:?Set the restored Application Release image}"
: "${CONTEXTA_RECOVERY_AGE_IDENTITY_FILE:?Set the offline age identity file}"
media_variable="CONTEXTA_RECOVERY_${environment^^}_MEDIA_DESTINATION"
media_destination="${!media_variable:?Set an empty recovery media destination}"

for command in age pg_restore podman psql python3 rclone sha256sum tar; do
  command -v "$command" >/dev/null 2>&1 || {
    printf 'Required recovery command is missing: %s\n' "$command" >&2
    exit 1
  }
done
if [[ ! "$media_destination" =~ ^[A-Za-z0-9._-]+: ]]; then
  printf 'Recovery media must use a named rclone remote, not a local filesystem path.\n' >&2
  exit 1
fi

database_name="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.urlparse(sys.argv[1]).path.lstrip("/"))' "$CONTEXTA_RECOVERY_DATABASE_URL")"
if [[ -z "$database_name" || "$database_name" =~ ^(postgres|contexta_staging|contexta_production)$ ]]; then
  printf 'Refusing to restore into a primary or ambiguous database: %s\n' "$database_name" >&2
  exit 1
fi
table_count="$(psql "$CONTEXTA_RECOVERY_DATABASE_URL" -Atc "select count(*) from pg_catalog.pg_tables where schemaname = 'public'")"
if [[ "$table_count" != 0 ]]; then
  printf 'Recovery database must be empty; found %s public tables.\n' "$table_count" >&2
  exit 1
fi
if rclone lsf "$media_destination" 2>/dev/null | head -n 1 | grep -q .; then
  printf 'Recovery media destination must be empty.\n' >&2
  exit 1
fi

temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT
source_root="${CONTEXTA_BACKUP_DESTINATION%/}/$snapshot"
rclone copy "$source_root/control" "$temporary/control"
(
  cd "$temporary/control"
  sha256sum --check manifest.sha256
)
age --decrypt --identity "$CONTEXTA_RECOVERY_AGE_IDENTITY_FILE" \
  --output "$temporary/contexta-config.tar" "$temporary/control/contexta-config.tar.age"
for required_path in \
  etc/contexta/infra/garage/garage.toml \
  etc/contexta/infra/garage/keys \
  etc/contexta/staging/runtime.env \
  etc/contexta/production/runtime.env \
  home/contexta/.config/rclone/rclone.conf; do
  tar -tf "$temporary/contexta-config.tar" | sed 's#/$##' | grep -Fqx "$required_path" || {
    printf 'Encrypted recovery bundle is missing %s.\n' "$required_path" >&2
    exit 1
  }
done
pg_restore --exit-on-error --no-owner --no-privileges \
  --dbname "$CONTEXTA_RECOVERY_DATABASE_URL" "$temporary/control/$environment.pgdump"
rclone copy "$source_root/media/$environment" "$media_destination" --immutable --metadata

# The recovery runtime file must address the restored database and media Bucket, never a primary target.
podman run --rm --network contexta-backend \
  --env-file "$CONTEXTA_RECOVERY_RUNTIME_ENV" \
  -v /srv/contexta/state/storage:/run/contexta/storage-state:ro \
  "$CONTEXTA_RECOVERY_APPLICATION_IMAGE" \
  node dist/ops/storage/maintenance.js verify-live

printf 'Recovery drill restored %s from %s and verified every restored Audio Asset SHA-256.\n' \
  "$environment" "$snapshot"
