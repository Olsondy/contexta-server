#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
IMAGES_ENV="${CONTEXTA_IMAGES_ENV:-/etc/contexta/infra/images.env}"

failures=0

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  failures=$((failures + 1))
}

pass() {
  printf 'PASS: %s\n' "$1"
}

warn() {
  printf 'WARN: %s\n' "$1" >&2
}

for command in podman openssl sha256sum tar curl stat flock tac nproc python3 rclone age jq; do
  if command -v "$command" >/dev/null 2>&1; then
    pass "$command is installed"
  else
    fail "$command is required"
  fi
done

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ "${ID:-}" == ubuntu && "${VERSION_ID:-}" == 24.04 ]]; then
    pass 'Ubuntu 24.04 host detected'
  else
    fail "Expected Ubuntu 24.04, found ${PRETTY_NAME:-unknown}"
  fi
else
  fail '/etc/os-release is unavailable'
fi

if [[ "$(id -un)" == contexta ]]; then
  pass 'running as contexta'
else
  fail 'run deployment commands as the contexta user'
fi

if command -v podman >/dev/null 2>&1; then
  if podman info --format '{{.Host.Security.Rootless}}' 2>/dev/null | grep -qx true; then
    pass 'Podman is rootless'
  else
    fail 'Podman must run rootless for contexta'
  fi
  if podman compose version >/dev/null 2>&1; then
    pass 'Podman Compose provider is available'
  else
    fail 'podman compose provider is unavailable'
  fi
fi

memory_kib="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || true)"
if [[ "$memory_kib" =~ ^[0-9]+$ ]] && (( memory_kib >= 3500000 )); then
  pass 'host memory meets the 4GB-class deployment baseline'
else
  fail 'host memory is below the 4GB-class deployment baseline'
fi

cpu_count="$(nproc 2>/dev/null || true)"
if [[ "$cpu_count" =~ ^[0-9]+$ ]] && (( cpu_count >= 2 )); then
  pass 'host CPU meets the 2-core deployment baseline'
else
  fail 'host CPU is below the 2-core deployment baseline'
fi

available_kib="$(df -Pk /srv 2>/dev/null | awk 'NR==2 {print $4}')"
if [[ "$available_kib" =~ ^[0-9]+$ ]] && (( available_kib >= 10485760 )); then
  pass 'at least 10GiB is available under /srv'
else
  fail 'less than 10GiB is available under /srv'
fi

private_files=(
  "$IMAGES_ENV"
  /etc/contexta/infra/postgres/admin-password
  /etc/contexta/infra/postgres/staging-migrator-password
  /etc/contexta/infra/postgres/staging-app-password
  /etc/contexta/infra/postgres/production-migrator-password
  /etc/contexta/infra/postgres/production-app-password
  /etc/contexta/infra/garage/garage.toml
  /etc/contexta/infra/garage/rpc-secret
  /etc/contexta/infra/garage/admin-token
  /etc/contexta/infra/garage/metrics-token
  /etc/contexta/infra/garage/webui.env
  /etc/contexta/staging/runtime.env
  /etc/contexta/staging/migration.env
  /etc/contexta/production/runtime.env
  /etc/contexta/production/migration.env
)

for path in "${private_files[@]}"; do
  if [[ ! -s "$path" ]]; then
    fail "missing configuration: $path"
    continue
  fi
  mode="$(stat -c '%a' "$path")"
  if (( (8#$mode & 077) == 0 )); then
    pass "$path is private"
  else
    fail "$path must not be accessible by group or others (mode $mode)"
  fi
  if grep -Eqi 'change-me|replace-with|<64-hex-digest>|example\.com' "$path"; then
    fail "$path still contains a documented placeholder"
  fi
done

if [[ -s /etc/contexta/infra/garage/admin-token && -s /etc/contexta/infra/garage/webui.env ]]; then
  garage_admin_token="$(</etc/contexta/infra/garage/admin-token)"
  webui_admin_token="$(sed -n 's/^API_ADMIN_KEY=//p' /etc/contexta/infra/garage/webui.env)"
  if [[ -n "$garage_admin_token" && "$garage_admin_token" == "$webui_admin_token" ]]; then
    pass 'Garage WebUI uses the configured Garage Admin API token'
  else
    fail 'Garage WebUI API_ADMIN_KEY does not match the Garage Admin API token'
  fi
  unset garage_admin_token webui_admin_token
fi

if grep -qx 'APP_ENV=staging' /etc/contexta/staging/runtime.env 2>/dev/null \
  && grep -qx 'CONTENT_GENERATION_MOCK=false' /etc/contexta/staging/runtime.env 2>/dev/null; then
  pass 'staging uses the staging environment with the real Provider path'
else
  fail 'staging runtime must set APP_ENV=staging and CONTENT_GENERATION_MOCK=false'
fi

if grep -qx 'APP_ENV=production' /etc/contexta/production/runtime.env 2>/dev/null \
  && grep -qx 'CONTENT_GENERATION_MOCK=false' /etc/contexta/production/runtime.env 2>/dev/null; then
  pass 'production uses the production environment without Mock generation'
else
  fail 'production runtime must set APP_ENV=production and CONTENT_GENERATION_MOCK=false'
fi

if [[ -s "$IMAGES_ENV" ]]; then
  for variable in \
    CONTEXTA_NODE_IMAGE \
    CONTEXTA_POSTGRES_IMAGE \
    CONTEXTA_GARAGE_IMAGE \
    CONTEXTA_GARAGE_WEBUI_IMAGE; do
    value="$(sed -n "s/^$variable=//p" "$IMAGES_ENV")"
    if [[ "$value" =~ ^[^[:space:]]+@sha256:[0-9a-f]{64}$ ]]; then
      pass "$variable is digest-pinned"
      if command -v podman >/dev/null 2>&1 && podman image exists "$value"; then
        pass "$variable is present in the local rootless image store"
      else
        fail "$variable must be pulled into the contexta user's image store before preflight"
      fi
    else
      fail "$variable must be an image reference pinned by sha256 digest"
    fi
  done
fi

for compose_file in infra.yml staging.yml production.yml; do
  if [[ -s "$DEPLOY_ROOT/compose/$compose_file" ]]; then
    pass "$compose_file is installed"
  else
    fail "missing deployment Compose file: $DEPLOY_ROOT/compose/$compose_file"
  fi
done

for environment in staging production; do
  object_storage_directory="/srv/contexta/$environment/object-storage"
  if grep -qx 'OBJECT_STORAGE_LOCAL_ROOT=/var/lib/contexta/object-storage' "/etc/contexta/$environment/runtime.env" 2>/dev/null \
    && podman unshare test -d "$object_storage_directory" \
    && [[ "$(podman unshare stat -c %u "$object_storage_directory")" == 1000 ]]; then
    pass "$environment local object storage has an isolated persistent mount owned by container uid 1000"
  else
    fail "$environment local object storage needs initialize-host.sh and OBJECT_STORAGE_LOCAL_ROOT=/var/lib/contexta/object-storage"
  fi
  badge_directory="/srv/contexta/$environment/badge-assets"
  if grep -qx 'BADGE_ASSETS_LOCAL_ROOT=/var/lib/contexta/badge-assets' "/etc/contexta/$environment/runtime.env" 2>/dev/null \
    && podman unshare test -d "$badge_directory" \
    && [[ "$(podman unshare stat -c %u "$badge_directory")" == 1000 ]]; then
    pass "$environment badge assets have an isolated persistent mount owned by container uid 1000"
  else
    fail "$environment badge assets need initialize-host.sh and BADGE_ASSETS_LOCAL_ROOT=/var/lib/contexta/badge-assets"
  fi
  if grep -qx 'RENDER_FONTS_DIR=/var/lib/contexta/fonts' "/etc/contexta/$environment/runtime.env" 2>/dev/null; then
    pass "$environment reads render fonts from the read-only host mount"
  else
    fail "$environment runtime.env needs RENDER_FONTS_DIR=/var/lib/contexta/fonts"
  fi
done

for data_directory in \
  /srv/contexta/infra/postgres/data \
  /srv/contexta/infra/garage/meta \
  /srv/contexta/infra/garage/data; do
  if podman unshare test -d "$data_directory"; then
    pass "infra data directory exists: $data_directory"
  else
    fail "missing infra data directory $data_directory; run initialize-host.sh"
  fi
done

ip_region_directory=/srv/contexta/state/ip2region
if [[ -d "$ip_region_directory" ]]; then
  pass "IP region data directory exists"
  if [[ -r "$ip_region_directory/ip2region_v4.xdb" && -r "$ip_region_directory/ip2region_v6.xdb" ]]; then
    pass "IP region data is installed"
  else
    warn "IP region data is not installed; login locations stay empty until install-ip-region-data.sh runs"
  fi
else
  fail "missing $ip_region_directory; run initialize-host.sh"
fi

render_fonts_directory=/srv/contexta/state/fonts
if [[ -d "$render_fonts_directory" ]]; then
  missing_fonts=()
  for font in satoshi-latin-500-normal.woff2 satoshi-latin-700-normal.woff2 tsanger-yuyang-W05-700.woff2; do
    [[ -r "$render_fonts_directory/$font" ]] || missing_fonts+=("$font")
  done
  if [[ ${#missing_fonts[@]} -eq 0 ]]; then
    pass "render fonts are installed"
  else
    fail "render fonts missing (${missing_fonts[*]}); titled covers return 503 until install-render-fonts.sh runs"
  fi
else
  fail "missing $render_fonts_directory; run initialize-host.sh"
fi

storage_state=/srv/contexta/state/storage/status.json
if [[ -r "$storage_state" ]] \
  && jq -e '
    .schemaVersion == "object-storage-capacity.v1"
    and (.checkedAt | type == "string")
    and (.writesAllowed | type == "boolean")
    and .disk.warningPercent == 70
    and .disk.blockPercent == 80
  ' "$storage_state" >/dev/null 2>&1; then
  state_age=$(( $(date +%s) - $(stat -c %Y "$storage_state") ))
  if (( state_age >= 0 && state_age <= 900 )); then
    pass 'object-storage capacity state is valid and fresh'
    if [[ "$(jq -r '.writesAllowed' "$storage_state")" != true ]]; then
      fail 'object-storage capacity guard currently blocks new writes'
    fi
  else
    fail 'object-storage capacity state is older than 15 minutes'
  fi
else
  fail 'object-storage capacity timer has not published a valid state'
fi

if [[ -s /etc/contexta/backup/offsite.env ]]; then
  backup_mode="$(stat -c '%a' /etc/contexta/backup/offsite.env)"
  if (( (8#$backup_mode & 077) == 0 )); then
    pass 'off-site backup configuration is private'
  else
    fail "off-site backup configuration must use mode 600 (mode $backup_mode)"
  fi
else
  printf 'NOTICE: off-site backup is not configured; Deployment may proceed, but Go-live recovery gate remains open.\n'
fi

if (( failures > 0 )); then
  printf 'Preflight failed with %d issue(s).\n' "$failures" >&2
  exit 1
fi

printf 'Deployment preflight passed.\n'
