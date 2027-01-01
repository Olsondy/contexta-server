#!/usr/bin/env bash
set -euo pipefail

# Removes old Application Releases from this host: images, uploaded packages and release directories.
# Kept are the running release of each environment, one previous release, and anything newer than
# what runs, which may be built but not deployed yet.

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

if [[ "${1:-}" != --confirm-prune ]]; then
  printf 'Usage: %s --confirm-prune\n' "$0" >&2
  exit 2
fi

STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
CONFIG_ROOT="${CONTEXTA_CONFIG_ROOT:-/etc/contexta}"
declare -A keep_images=() keep_versions=()
shopt -s nullglob

exec 9>"$STATE_ROOT/state/deployment.lock"
if ! flock --wait 120 9; then
  printf 'Another Contexta build, deployment, rollback, or prune operation is running.\n' >&2
  exit 1
fi

read_release() {
  release_image="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$1")"
  release_version="$(sed -n 's/^CONTEXTA_APPLICATION_VERSION=//p' "$1")"
  if [[ ! "$release_image" =~ ^sha256:[0-9a-f]{64}$ || ! "$release_version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf 'Release metadata is invalid, nothing was removed: %s\n' "$1" >&2
    exit 1
  fi
}

keep_release() {
  keep_images["$release_image"]=1
  keep_versions["$release_version"]=1
}

for environment in staging production; do
  path="$CONFIG_ROOT/$environment/release.env"
  if [[ -s "$path" ]]; then
    read_release "$path"
    keep_release
  fi
done
if (( ${#keep_versions[@]} == 0 )); then
  printf 'No running release is recorded, nothing was removed.\n' >&2
  exit 1
fi
newest_running="$(printf '%s\n' "${!keep_versions[@]}" | sort -V | tail -n 1)"

# One previous release stays for rollback; production comes first when the environments differ.
for environment in production staging; do
  path="$CONFIG_ROOT/$environment/previous.env"
  if [[ -s "$path" ]]; then
    read_release "$path"
    if [[ -z "${keep_images[$release_image]:-}" ]]; then
      keep_release
      break
    fi
  fi
done

keeps_version() {
  [[ -n "${keep_versions[$1]:-}" ]] && return 0
  [[ "$1" != "$newest_running" && "$(printf '%s\n' "$1" "$newest_running" | sort -V | tail -n 1)" == "$1" ]]
}

mapfile -t candidate_ids < <(
  podman images \
    --filter label=org.opencontainers.image.source=https://github.com/Olsondy/contexta-server \
    --format '{{.ID}}' | sort -u
)

removed_images=0
for candidate_id in "${candidate_ids[@]}"; do
  # Podman prints bare hex IDs; the keep set uses the sha256: form from the env files.
  full_id="sha256:$(podman image inspect --format '{{.Id}}' "$candidate_id" | sed 's/^sha256://')"
  version="$(podman image inspect --format '{{index .Labels "org.opencontainers.image.version"}}' "$candidate_id")"
  if [[ -n "${keep_images[$full_id]:-}" ]]; then
    continue
  fi
  # A kept version built again leaves its replaced image behind, so only newer versions are spared here.
  if [[ -n "$version" && -z "${keep_versions[$version]:-}" ]] && keeps_version "$version"; then
    continue
  fi
  podman image rm "$full_id"
  removed_images=$((removed_images + 1))
done

removed_packages=0
for path in "$STATE_ROOT"/incoming/contexta-server-v*; do
  if [[ -f "$path" && "${path##*/}" =~ ^contexta-server-(v[0-9]+\.[0-9]+\.[0-9]+)(\.tar\.gz|-build\.tar\.gz|-image\.tar\.gz|\.manifest|\.sha256)$ ]] \
    && ! keeps_version "${BASH_REMATCH[1]}"; then
    rm -- "$path"
    removed_packages=$((removed_packages + 1))
  fi
done

removed_directories=0
for path in "$STATE_ROOT"/releases/v*; do
  if [[ -d "$path" && "${path##*/}" =~ ^(v[0-9]+\.[0-9]+\.[0-9]+)-[0-9a-f]{40}$ ]] \
    && ! keeps_version "${BASH_REMATCH[1]}"; then
    rm -rf -- "$path"
    removed_directories=$((removed_directories + 1))
  fi
done

printf 'Kept %s. Removed %d image(s), %d package file(s) and %d release director(ies).\n' \
  "$(printf '%s\n' "${!keep_versions[@]}" | sort -V | paste -sd ' ' -)" \
  "$removed_images" "$removed_packages" "$removed_directories"
