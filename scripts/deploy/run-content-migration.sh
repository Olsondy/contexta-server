#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 8>&- 9>&-
}

command="${1:-}"
environment="${2:-}"
job="${3:-}"
mode="${4:-import}"
if [[ $# -lt 3 || $# -gt 4 || ! "$job" =~ ^[a-f0-9-]{36}$ ||
      ( "$environment" != staging && "$environment" != production ) ||
      ( "$mode" != import && "$mode" != promote ) ||
      ( "$mode" == promote && "$environment" != production ) ]]; then
  printf 'Usage: %s <prepare|start|status|report|run> <staging|production> <uuid> [import|promote]\n' "$0" >&2
  exit 2
fi
if [[ "$(id -un)" != contexta ]]; then
  printf 'Run content migration as the dedicated contexta user.\n' >&2
  exit 1
fi
DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
incoming="$STATE_ROOT/incoming/$environment/$job"
output="$STATE_ROOT/$environment/content-migration/$job"
unit="contexta-content-$environment-$job"
status() {
  printf '{"jobId":"%s","environment":"%s","state":"%s"}\n' "$job" "$environment" "$1" > "$incoming/status.json.partial"
  mv "$incoming/status.json.partial" "$incoming/status.json"
}
prepare() {
  # Uploaded files are immutable once started. Only the container output directory belongs
  # to its mapped uid; the host user retains control of requests and lifecycle status.
  mkdir -p "$STATE_ROOT/incoming/$environment" "$STATE_ROOT/$environment/content-migration"
  chmod 755 "$STATE_ROOT/incoming/$environment" "$STATE_ROOT/$environment/content-migration"
  [[ ! -e "$incoming/status.json" ]] || exit 1
  mkdir -p -m 755 "$incoming" "$output"
  podman unshare chown 1000:1000 "$output"
}
case "$command" in
  prepare) prepare; exit 0 ;;
  status)
    export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    if [[ ! -f "$incoming/status.json" ]]; then
      printf '{"jobId":"%s","environment":"%s","state":"uploading"}\n' "$job" "$environment"
      exit 0
    elif ! systemctl --user show -p ActiveState --value "$unit.service" | grep -Eq '^(active|activating|deactivating)$' &&
         grep -Eq '"state":"(running|queued)"' "$incoming/status.json"; then
      status interrupted
    fi
    cat "$incoming/status.json"; exit 0 ;;
  report)
    if [[ -f "$output/import-report.json" ]]; then cat "$output/import-report.json"
    elif [[ -f "$output/import-failure.json" ]]; then cat "$output/import-failure.json"
    elif [[ "$environment" == production && -f "$STATE_ROOT/staging/content-migration/$job/export-failure.json" ]]; then
      cat "$STATE_ROOT/staging/content-migration/$job/export-failure.json"
    else cat "$incoming/status.json"; fi
    exit 0 ;;
  start)
    [[ -f "$incoming/request.json" && ! -e "$incoming/status.json" ]] || exit 1
    export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    # A per-job lock also makes retries safe if SSH disconnected after systemd accepted it.
    exec 8>"$incoming/start.lock"
    flock --nonblock 8 || exit 1
    [[ ! -e "$incoming/status.json" ]] || exit 1
    chmod 644 "$incoming/request.json"
    if [[ "$mode" == import ]]; then
      expected="$(cat "$incoming/package.ctxa.sha256")"
      [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 1
      actual="$(sha256sum "$incoming/package.ctxa")"
      [[ "${actual%% *}" == "$expected" ]] || exit 1
    fi
    status queued
    if ! systemd-run --user --unit "$unit" --collect --property=Type=exec \
      "$DEPLOY_ROOT/scripts/deploy/run-content-migration.sh" run "$environment" "$job" "$mode" 8>&- 9>&-; then
      status failed
      exit 1
    fi
    exit 0 ;;
  run) ;;
  *) printf 'Unknown command.\n' >&2; exit 2 ;;
esac

exec 9>"$STATE_ROOT/state/deployment.lock"
container_name=''
compose_pid=''
cleanup() {
  local result=$?
  trap - EXIT INT TERM
  if [[ -n "$compose_pid" ]]; then
    podman rm --force --ignore "$container_name" >/dev/null 2>&1 || result=1
    kill "$compose_pid" 2>/dev/null || true
    wait "$compose_pid" 2>/dev/null || true
  fi
  if [[ "$result" == 0 ]]; then status succeeded; else status failed; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! flock --shared --nonblock 9; then
  printf 'Content migration deferred: deployment lock is busy; submit a new job.\n' >&2
  exit 1
fi
status running
run_container() {
  local env="$1" operation="$2" archive="$3"
  container_name="contexta-$env-content-$job-$operation"
  [[ -s "/etc/contexta/$env/release.env" ]] || exit 1
  podman compose --env-file "/etc/contexta/$env/release.env" \
    -f "$DEPLOY_ROOT/compose/$env.yml" --profile operations \
    run --rm --no-deps --name "$container_name" content-migration-ops \
    node --conditions=react-server dist/ops/content-migration/operations.js "$operation" \
    "/incoming/$job/request.json" "$archive" "/migration-output/$job" &
  compose_pid=$!
  wait "$compose_pid"
  compose_pid=''
}
if [[ "$mode" == promote ]]; then
  staging_incoming="$STATE_ROOT/incoming/staging/$job"
  staging_output="$STATE_ROOT/staging/content-migration/$job"
  mkdir -p "$STATE_ROOT/incoming/staging" "$STATE_ROOT/staging/content-migration"
  chmod 755 "$STATE_ROOT/incoming/staging" "$STATE_ROOT/staging/content-migration"
  mkdir -m 755 "$staging_incoming" "$staging_output"
  cp "$incoming/request.json" "$staging_incoming/request.json"
  chmod 644 "$staging_incoming/request.json"
  podman unshare chown 1000:1000 "$staging_output"
  run_container staging export "/migration-output/$job/package.ctxa"
  cp "$staging_output/package.ctxa" "$incoming/package.ctxa"
  cp "$staging_output/package.ctxa.sha256" "$incoming/package.ctxa.sha256"
fi
# Validate before launching the importer, and again inside it before opening a transaction.
expected="$(cat "$incoming/package.ctxa.sha256")"
[[ "$expected" =~ ^[a-f0-9]{64}$ ]] || exit 1
actual="$(sha256sum "$incoming/package.ctxa")"
[[ "${actual%% *}" == "$expected" ]] || exit 1
chmod 644 "$incoming/request.json" "$incoming/package.ctxa" "$incoming/package.ctxa.sha256"
run_container "$environment" import "/incoming/$job/package.ctxa"
