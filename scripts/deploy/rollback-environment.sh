#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

environment="${1:-}"
confirmation="${2:-}"
if [[ "$environment" != staging && "$environment" != production ]]; then
  printf 'Usage: %s <staging|production> --confirm-rollback\n' "$0" >&2
  exit 2
fi
if [[ "$confirmation" != --confirm-rollback ]]; then
  printf 'Rollback requires the exact --confirm-rollback acknowledgement.\n' >&2
  exit 1
fi

STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
env_dir="/etc/contexta/$environment"
compose_file="$DEPLOY_ROOT/compose/$environment.yml"
current_env="$env_dir/release.env"
previous_env="$env_dir/previous.env"
maintenance_flag="$STATE_ROOT/state/production.maintenance"

exec 9>"$STATE_ROOT/state/deployment.lock"
if ! flock --wait 120 9; then
  printf 'Another Contexta build, deployment, rollback, or prune operation is running.\n' >&2
  exit 1
fi

if [[ "$environment" == production ]]; then
  health_url=http://127.0.0.1:3100/health/ready
else
  health_url=http://127.0.0.1:3200/health/ready
fi

if [[ ! -s "$current_env" || ! -s "$previous_env" ]]; then
  printf 'Both current and previous release metadata are required.\n' >&2
  exit 1
fi

old_image="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$current_env")"
target_image="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$previous_env")"
target_version="$(sed -n 's/^CONTEXTA_APPLICATION_VERSION=//p' "$previous_env")"
if [[ ! "$old_image" =~ ^sha256:[0-9a-f]{64}$ || ! "$target_image" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  printf 'Current or previous release metadata is invalid.\n' >&2
  exit 1
fi
if ! podman image exists "$target_image"; then
  printf 'Rollback image is no longer present: %s\n' "$target_image" >&2
  exit 1
fi

compose_with() {
  local release_environment_file="$1"
  shift
  podman compose --env-file "$release_environment_file" -f "$compose_file" "$@"
}

remove_maintenance=0

wait_for_readiness() {
  for _ in {1..36}; do
    if curl --fail --silent --show-error --max-time 3 "$health_url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  return 1
}

cleanup() {
  if [[ "$environment" == production && "$remove_maintenance" == 1 ]]; then
    rm -f -- "$maintenance_flag"
  fi
}
trap cleanup EXIT

if [[ "$environment" == production ]]; then
  touch "$maintenance_flag"
  chmod 644 "$maintenance_flag"
  compose_with "$current_env" stop worker || true
else
  compose_with "$current_env" --profile manual-worker stop worker >/dev/null 2>&1 || true
fi

install -m 600 "$current_env" "$env_dir/release.swap"
install -m 600 "$previous_env" "$current_env.new"
mv "$current_env.new" "$current_env"
mv "$env_dir/release.swap" "$previous_env"

if [[ "$environment" == production ]]; then
  compose_with "$current_env" up -d --force-recreate web worker
else
  compose_with "$current_env" up -d --force-recreate web
fi

if ! wait_for_readiness; then
  printf 'Rollback target failed readiness; restoring the image used before rollback.\n' >&2
  install -m 600 "$previous_env" "$env_dir/release.failed-target"
  install -m 600 "$current_env" "$previous_env.new"
  mv "$previous_env.new" "$previous_env"
  mv "$env_dir/release.failed-target" "$current_env"
  if [[ "$environment" == production ]]; then
    compose_with "$current_env" up -d --force-recreate web worker
  else
    compose_with "$current_env" up -d --force-recreate web
  fi
  if wait_for_readiness; then
    remove_maintenance=1
  else
    printf 'The pre-rollback %s application also failed readiness; maintenance remains enabled.\n' \
      "$environment" >&2
  fi
  exit 1
fi

printf '%s environment=%s rollback_to=%s image=%s from_image=%s\n' \
  "$(date --iso-8601=seconds)" "$environment" "$target_version" "$target_image" "$old_image" \
  >> "$STATE_ROOT/state/deployment-history.log"
chmod 600 "$STATE_ROOT/state/deployment-history.log"

remove_maintenance=1
trap - EXIT
if [[ "$environment" == production ]]; then
  rm -f -- "$maintenance_flag"
fi
printf '%s rolled back to %s (%s); no down migration was executed.\n' \
  "$environment" "$target_version" "$target_image"
