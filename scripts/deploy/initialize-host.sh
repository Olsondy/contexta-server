#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -un)" != contexta ]]; then
  printf 'Run this script as the dedicated contexta user.\n' >&2
  exit 1
fi

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"

umask 077

install -d -m 700 \
  /etc/contexta/infra/postgres \
  /etc/contexta/infra/garage \
  /etc/contexta/staging \
  /etc/contexta/production \
  /etc/contexta/backup \
  "$STATE_ROOT/incoming" \
  "$STATE_ROOT/releases"
install -d -m 755 "$STATE_ROOT/state"
install -d -m 755 "$STATE_ROOT/state/storage"
install -d -m 755 "$STATE_ROOT/state/ip2region"
install -d -m 755 "$STATE_ROOT/state/fonts"
# Infra data lives beside the other persistent data instead of in Podman named volumes.
# Container root maps to contexta, so the images take ownership of these on first start.
install -d -m 700 \
  "$STATE_ROOT/infra" \
  "$STATE_ROOT/infra/postgres" \
  "$STATE_ROOT/infra/postgres/data" \
  "$STATE_ROOT/infra/garage" \
  "$STATE_ROOT/infra/garage/meta" \
  "$STATE_ROOT/infra/garage/data"

generate_hex_secret() {
  local path="$1"
  local bytes="$2"
  if [[ ! -e "$path" ]]; then
    openssl rand -hex "$bytes" > "$path"
  fi
  chmod 600 "$path"
}

generate_hex_secret /etc/contexta/infra/postgres/admin-password 32
for environment in staging production; do
  install -d -m 755 "$STATE_ROOT/$environment"
  podman unshare mkdir -p "$STATE_ROOT/$environment/object-storage"
  podman unshare chown 1000:1000 "$STATE_ROOT/$environment/object-storage"
  podman unshare chmod 755 "$STATE_ROOT/$environment/object-storage"
  podman unshare mkdir -p "$STATE_ROOT/$environment/badge-assets"
  podman unshare chown 1000:1000 "$STATE_ROOT/$environment/badge-assets"
  podman unshare chmod 755 "$STATE_ROOT/$environment/badge-assets"
  podman unshare mkdir -p "$STATE_ROOT/$environment/content-migration"
  podman unshare chown 1000:1000 "$STATE_ROOT/$environment/content-migration"
  podman unshare chmod 755 "$STATE_ROOT/$environment/content-migration"
  generate_hex_secret "/etc/contexta/infra/postgres/$environment-migrator-password" 32
  generate_hex_secret "/etc/contexta/infra/postgres/$environment-app-password" 32
done

generate_hex_secret /etc/contexta/infra/garage/rpc-secret 32
generate_hex_secret /etc/contexta/infra/garage/admin-token 32
generate_hex_secret /etc/contexta/infra/garage/metrics-token 32

if ! podman network exists contexta-backend; then
  podman network create contexta-backend >/dev/null
fi

for required in \
  "$DEPLOY_ROOT/compose/infra.yml" \
  /etc/contexta/infra/images.env \
  /etc/contexta/infra/garage/garage.toml \
  /etc/contexta/infra/garage/webui.env \
  /etc/contexta/staging/runtime.env \
  /etc/contexta/staging/migration.env \
  /etc/contexta/production/runtime.env \
  /etc/contexta/production/migration.env; do
  if [[ ! -s "$required" ]]; then
    printf 'Configuration still needs to be created: %s\n' "$required" >&2
    missing=1
  fi
done

if [[ "${missing:-0}" == 1 ]]; then
  printf 'Host primitives are ready; create the listed files before running preflight.\n'
else
  chmod 600 \
    /etc/contexta/infra/images.env \
    /etc/contexta/infra/garage/garage.toml \
    /etc/contexta/infra/garage/webui.env \
    /etc/contexta/staging/runtime.env \
    /etc/contexta/staging/migration.env \
    /etc/contexta/production/runtime.env \
    /etc/contexta/production/migration.env
fi

printf 'Host directories, secrets, and rootless network are ready.\n'
printf 'After filling configuration: run %s/scripts/deploy/preflight.sh, then bootstrap PostgreSQL and Garage.\n' "$DEPLOY_ROOT"
