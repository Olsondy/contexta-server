#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

if [[ "${1:-}" != --confirm-prune ]]; then
  printf 'Usage: %s --confirm-prune\n' "$0" >&2
  exit 2
fi

STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
declare -A keep=()

exec 9>"$STATE_ROOT/state/deployment.lock"
if ! flock --wait 120 9; then
  printf 'Another Contexta build, deployment, rollback, or prune operation is running.\n' >&2
  exit 1
fi

for path in \
  /etc/contexta/staging/release.env \
  /etc/contexta/staging/previous.env \
  /etc/contexta/production/release.env \
  /etc/contexta/production/previous.env; do
  if [[ -s "$path" ]]; then
    image_id="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$path")"
    if [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      keep["$image_id"]=1
    fi
  fi
done

if [[ -s "$STATE_ROOT/state/deployment-history.log" ]]; then
  while IFS= read -r image_id; do
    [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || continue
    keep["$image_id"]=1
    if (( ${#keep[@]} >= 3 )); then
      break
    fi
  done < <(tac "$STATE_ROOT/state/deployment-history.log" \
    | sed -n 's/.* image=\(sha256:[0-9a-f]\{64\}\).*/\1/p')
fi

mapfile -t candidate_ids < <(
  podman images \
    --filter label=org.opencontainers.image.source=https://github.com/Olsondy/contexta-server \
    --format '{{.ID}}' | sort -u
)

removed=0
for candidate_id in "${candidate_ids[@]}"; do
  # Podman prints bare hex IDs; the keep set uses the sha256: form from env files and history.
  full_id="sha256:$(podman image inspect --format '{{.Id}}' "$candidate_id" | sed 's/^sha256://')"
  if [[ -n "${keep[$full_id]:-}" ]]; then
    continue
  fi
  podman image rm "$full_id"
  removed=$((removed + 1))
done

printf 'Removed %d unused Contexta application image(s); active and recent deployment images were retained.\n' "$removed"
