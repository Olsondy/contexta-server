#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

usage() {
  printf 'Usage: %s <staging|production> <vX.Y.Z> [--confirm <vX.Y.Z>]\n' "$0" >&2
  exit 2
}

environment="${1:-}"
version="${2:-}"
confirmation=''
if [[ "${3:-}" == --confirm ]]; then
  confirmation="${4:-}"
fi

if [[ "$environment" != staging && "$environment" != production ]]; then
  usage
fi
if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  usage
fi
if [[ "$environment" == production && "$confirmation" != "$version" ]]; then
  printf 'Production promotion requires: --confirm %s\n' "$version" >&2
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

mapfile -t candidates < <(find "$STATE_ROOT/releases" -mindepth 1 -maxdepth 1 -type d -name "$version-*" -print)
if (( ${#candidates[@]} != 1 )); then
  printf 'Expected exactly one built release for %s, found %d.\n' "$version" "${#candidates[@]}" >&2
  exit 1
fi

candidate_env="${candidates[0]}/release.env"
if [[ ! -s "$candidate_env" || ! -s "$compose_file" ]]; then
  printf 'Release metadata or Compose file is missing.\n' >&2
  exit 1
fi

declared_version="$(sed -n 's/^CONTEXTA_APPLICATION_VERSION=//p' "$candidate_env")"
image_id="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$candidate_env")"
if [[ "$declared_version" != "$version" || ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  printf 'Release metadata is invalid.\n' >&2
  exit 1
fi
if ! podman image exists "$image_id"; then
  printf 'The recorded application image is not present: %s\n' "$image_id" >&2
  exit 1
fi

for required in "$env_dir/runtime.env" "$env_dir/migration.env"; do
  if [[ ! -s "$required" ]]; then
    printf 'Required environment file is missing: %s\n' "$required" >&2
    exit 1
  fi
done

compose_with() {
  local release_environment_file="$1"
  shift
  podman compose --env-file "$release_environment_file" -f "$compose_file" "$@"
}

had_current=0
if [[ -s "$current_env" ]]; then
  had_current=1
fi
pointer_switched=0
deployment_succeeded=0

wait_for_readiness() {
  for _ in {1..36}; do
    if curl --fail --silent --show-error --max-time 3 "$health_url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  return 1
}

restore_previous_pointer() {
  if [[ "$pointer_switched" != 1 ]]; then
    return
  fi
  if [[ "$had_current" == 1 && -s "$previous_env" ]]; then
    install -m 600 "$previous_env" "$current_env.restore"
    mv "$current_env.restore" "$current_env"
  else
    rm -f -- "$current_env"
  fi
  pointer_switched=0
}

cleanup() {
  if [[ "$deployment_succeeded" != 1 ]]; then
    local switched_before_cleanup="$pointer_switched"
    restore_previous_pointer
    if [[ -s "$current_env" ]]; then
      if [[ "$environment" == production ]]; then
        if [[ "$switched_before_cleanup" == 1 ]]; then
          compose_with "$current_env" up -d --force-recreate web worker >/dev/null || true
        else
          compose_with "$current_env" up -d web worker >/dev/null || true
        fi
      else
        if [[ "$switched_before_cleanup" == 1 ]]; then
          compose_with "$current_env" up -d --force-recreate web >/dev/null || true
        else
          compose_with "$current_env" up -d web >/dev/null || true
        fi
      fi
      if wait_for_readiness; then
        if [[ "$environment" == production ]]; then
          rm -f -- "$maintenance_flag"
        fi
      else
        printf 'Previous %s application did not recover readiness.\n' "$environment" >&2
      fi
    else
      if [[ "$environment" == production ]]; then
        compose_with "$candidate_env" stop web worker >/dev/null 2>&1 || true
      else
        compose_with "$candidate_env" --profile manual-worker stop web worker >/dev/null 2>&1 || true
      fi
      printf 'No previous %s release exists; no application was left active.\n' "$environment" >&2
    fi
  fi
}
trap cleanup EXIT

if [[ "$environment" == production ]]; then
  touch "$maintenance_flag"
  chmod 644 "$maintenance_flag"
  if [[ -s "$current_env" ]]; then
    compose_with "$current_env" stop worker || true
  fi
fi

printf 'Running the %s migration from %s...\n' "$environment" "$image_id"
compose_with "$candidate_env" --profile operations run --rm --no-deps migrate

if [[ -s "$current_env" ]]; then
  install -m 600 "$current_env" "$previous_env.new"
  mv "$previous_env.new" "$previous_env"
fi
install -m 600 "$candidate_env" "$current_env.new"
mv "$current_env.new" "$current_env"
pointer_switched=1

if [[ "$environment" == production ]]; then
  compose_with "$current_env" up -d --force-recreate web worker
else
  compose_with "$current_env" --profile manual-worker stop worker >/dev/null 2>&1 || true
  compose_with "$current_env" up -d --force-recreate web
fi

printf 'Waiting for %s readiness...\n' "$environment"
if ! wait_for_readiness; then
  printf '%s failed readiness; restoring the previous application image.\n' "$environment" >&2
  exit 1
fi

deployment_succeeded=1
pointer_switched=0
printf '%s environment=%s version=%s image=%s\n' \
  "$(date --iso-8601=seconds)" "$environment" "$version" "$image_id" \
  >> "$STATE_ROOT/state/deployment-history.log"
chmod 600 "$STATE_ROOT/state/deployment-history.log"

trap - EXIT
if [[ "$environment" == production ]]; then
  rm -f -- "$maintenance_flag"
fi

printf '%s now runs %s from the previously built image %s.\n' \
  "$environment" "$version" "$image_id"
