#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

environment="${1:-}"
command="${2:-}"
if [[ $# != 2 || ( "$environment" != staging && "$environment" != production ) ||
      ( "$command" != finalize-closures && "$command" != prune-records ) ]]; then
  printf 'Usage: %s <staging|production> <finalize-closures|prune-records>\n' "$0" >&2
  exit 2
fi
if [[ "$(id -un)" != contexta ]]; then
  printf 'Run learner identity maintenance as the dedicated contexta user.\n' >&2
  exit 1
fi

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
release_env="/etc/contexta/$environment/release.env"

# Do not overlap deployment/migration/rollback or race a release pointer change.
exec 9>"$STATE_ROOT/state/deployment.lock"
if ! flock --shared --nonblock 9; then
  printf 'Learner identity maintenance deferred: deployment lock is busy.\n' >&2
  exit 1
fi
if [[ ! -s "$release_env" ]]; then
  printf 'Skipping %s: no deployed Application Release.\n' "$environment"
  exit 0
fi

# Keep the deployment lock until this invocation's container is gone, including
# when systemd terminates the oneshot. Container names never contain learner data.
container_name="contexta-$environment-learner-$command-$$"
compose_pid=''
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$compose_pid" ]]; then
    if ! podman rm --force --ignore "$container_name" >/dev/null 2>&1; then
      printf 'Learner identity maintenance container cleanup failed; inspect local Podman state.\n' >&2
      status=1
    fi
    kill "$compose_pid" 2>/dev/null || true
    wait "$compose_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

podman compose --env-file "$release_env" \
  -f "$DEPLOY_ROOT/compose/$environment.yml" \
  --profile operations run --rm --no-deps --name "$container_name" learner-identity-ops \
  node dist/ops/learner-identity/maintenance.js "$command" &
compose_pid=$!
wait "$compose_pid"
