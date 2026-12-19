#!/usr/bin/env bash
set -euo pipefail

# Keep the deployment lock in this shell, never in Podman's long-lived descendants.
podman() {
  command podman "$@" 9>&-
}

usage() {
  printf 'Usage: %s <release.tar.gz> <release.sha256> <release.manifest> [--assemble]\n' "$0" >&2
  exit 2
}

archive="${1:-}"
checksum_file="${2:-}"
manifest_file="${3:-}"
mode="${4:-}"
[[ $# -le 4 && ( -z "$mode" || "$mode" == --assemble ) ]] || usage
[[ -n "$archive" && -n "$checksum_file" && -n "$manifest_file" ]] || usage

for path in "$archive" "$checksum_file" "$manifest_file"; do
  if [[ ! -f "$path" ]]; then
    printf 'Release input does not exist: %s\n' "$path" >&2
    exit 1
  fi
done

STATE_ROOT="${CONTEXTA_STATE_ROOT:-/srv/contexta}"
DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
IMAGES_ENV="${CONTEXTA_IMAGES_ENV:-/etc/contexta/infra/images.env}"

exec 9>"$STATE_ROOT/state/deployment.lock"
if ! flock --wait 120 9; then
  printf 'Another Contexta build, deployment, rollback, or prune operation is running.\n' >&2
  exit 1
fi

version="$(awk -F= '$1 == "VERSION" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
commit="$(awk -F= '$1 == "COMMIT" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
manifest_asset="$(awk -F= '$1 == "ASSET" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
expected_checksum="$(awk -F= '$1 == "SHA256" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
checksum_sidecar="$(awk 'NR == 1 {print $1}' "$checksum_file")"

if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  printf 'Invalid release version in manifest.\n' >&2
  exit 1
fi
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'Invalid full commit SHA in manifest.\n' >&2
  exit 1
fi
if [[ "$manifest_asset" != "$(basename "$archive")" ]]; then
  printf 'Manifest asset does not match uploaded archive.\n' >&2
  exit 1
fi
if [[ ! "$expected_checksum" =~ ^[0-9a-f]{64}$ || "$checksum_sidecar" != "$expected_checksum" ]]; then
  printf 'Checksum metadata is invalid or inconsistent.\n' >&2
  exit 1
fi

actual_checksum="$(sha256sum "$archive" | awk '{print $1}')"
if [[ "$actual_checksum" != "$expected_checksum" ]]; then
  printf 'Release SHA-256 verification failed.\n' >&2
  exit 1
fi

expected_prefix="contexta-server-$version/"
invalid_entry="$(
  tar -tzf "$archive" | awk -v prefix="$expected_prefix" '
    index($0, prefix) != 1 || $0 ~ /(^|\/)\.\.($|\/)/ || $0 ~ /^\// { print; exit }
  '
)"
if [[ -n "$invalid_entry" ]]; then
  printf 'Unsafe or unexpected archive entry: %s\n' "$invalid_entry" >&2
  exit 1
fi

forbidden_env="$(
  tar -tzf "$archive" | awk -F/ '
    {
      name=$NF
      if (name ~ /^\.env($|\.)/ && name !~ /\.example$/) { print; exit }
    }
  '
)"
if [[ -n "$forbidden_env" ]]; then
  printf 'Release contains a forbidden environment file: %s\n' "$forbidden_env" >&2
  exit 1
fi

# The developer machine compiles the tagged source (ADR 0074); the build asset sits next
# to the source asset and is pinned by the same manifest and checksum sidecar.
build_asset="$(awk -F= '$1 == "BUILD_ASSET" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
build_expected_checksum="$(awk -F= '$1 == "BUILD_SHA256" {print substr($0, index($0, "=") + 1)}' "$manifest_file")"
build_checksum_sidecar="$(awk -v asset="$build_asset" '$2 == asset {print $1}' "$checksum_file")"
build_archive="$(dirname "$archive")/$build_asset"

if [[ "$build_asset" != "contexta-server-$version-build.tar.gz" ]]; then
  printf 'Manifest build asset is missing or does not match the release version.\n' >&2
  exit 1
fi
if [[ ! -f "$build_archive" ]]; then
  printf 'Build asset was not uploaded next to the source asset: %s\n' "$build_archive" >&2
  exit 1
fi
if [[ ! "$build_expected_checksum" =~ ^[0-9a-f]{64}$ || "$build_checksum_sidecar" != "$build_expected_checksum" ]]; then
  printf 'Build asset checksum metadata is invalid or inconsistent.\n' >&2
  exit 1
fi
if [[ "$(sha256sum "$build_archive" | awk '{print $1}')" != "$build_expected_checksum" ]]; then
  printf 'Build asset SHA-256 verification failed.\n' >&2
  exit 1
fi

invalid_build_entry="$(
  tar -tzf "$build_archive" | awk '
    $0 !~ /^(\.\/)?(\.next(\/standalone(\/.*)?)?|dist(\/.*)?)\/?$/ || $0 ~ /(^|\/)\.\.($|\/)/ { print; exit }
  '
)"
if [[ -n "$invalid_build_entry" ]]; then
  printf 'Unsafe or unexpected build asset entry: %s\n' "$invalid_build_entry" >&2
  exit 1
fi
forbidden_build_env="$(
  tar -tzf "$build_archive" | awk -F/ '
    {
      name=$NF
      if (name ~ /^\.env($|\.)/ && name !~ /\.example$/) { print; exit }
    }
  '
)"
if [[ -n "$forbidden_build_env" ]]; then
  printf 'Build asset contains a forbidden environment file: %s\n' "$forbidden_build_env" >&2
  exit 1
fi

# A complete image is the default transport; --assemble retains the server-side
# assembly path from the verified source and compiled assets (ADR 0074).
image_asset="$(sed -n 's/^IMAGE_ASSET=//p' "$manifest_file")"
import_image=false
if [[ -n "$image_asset" && "$mode" != --assemble ]]; then
  import_image=true
  image_checksum="$(sed -n 's/^IMAGE_SHA256=//p' "$manifest_file")"
  expected_image_id="$(sed -n 's/^IMAGE_ID=//p' "$manifest_file")"
  image_platform="$(sed -n 's/^IMAGE_PLATFORM=//p' "$manifest_file")"
  image_archive="$(dirname "$archive")/$image_asset"
  if [[ "$image_asset" != "contexta-server-$version-image.tar.gz" ||
        ! "$image_checksum" =~ ^[0-9a-f]{64}$ ||
        ! "$expected_image_id" =~ ^sha256:[0-9a-f]{64}$ ||
        "$image_platform" != linux/amd64 ]]; then
    printf 'Invalid image release metadata.\n' >&2
    exit 1
  fi
  if [[ ! -f "$image_archive" ||
        "$(awk -v asset="$image_asset" '$2 == asset {print $1}' "$checksum_file")" != "$image_checksum" ||
        "$(sha256sum "$image_archive" | awk '{print $1}')" != "$image_checksum" ]]; then
    printf 'Image asset is missing or its SHA-256 verification failed.\n' >&2
    exit 1
  fi
else
  # Read only explicitly allowed non-secret settings; never source this file.
  node_image="$(sed -n 's/^CONTEXTA_NODE_IMAGE=//p' "$IMAGES_ENV")"
  npm_registry="$(sed -n 's/^CONTEXTA_NPM_REGISTRY=//p' "$IMAGES_ENV")"
  if [[ ! "$node_image" =~ ^[^[:space:]]+@sha256:[0-9a-f]{64}$ ]]; then
    printf 'CONTEXTA_NODE_IMAGE must be digest-pinned in %s.\n' "$IMAGES_ENV" >&2
    exit 1
  fi
  if [[ ! "$npm_registry" =~ ^https://[^[:space:]]+$ ]]; then
    printf 'CONTEXTA_NPM_REGISTRY must be an HTTPS URL in %s.\n' "$IMAGES_ENV" >&2
    exit 1
  fi
fi

release_dir="$STATE_ROOT/releases/$version-$commit"
if [[ -e "$release_dir" ]]; then
  printf 'Release directory already exists and is immutable: %s\n' "$release_dir" >&2
  exit 1
fi

temporary_dir="$(mktemp -d "$STATE_ROOT/releases/.build-$version-XXXXXX")"
stage_web_running="$(podman inspect --format '{{.State.Running}}' contexta-staging-web 2>/dev/null || true)"
stage_worker_running="$(podman inspect --format '{{.State.Running}}' contexta-staging-worker 2>/dev/null || true)"

resume_staging() {
  if [[ "$import_image" == false && -s /etc/contexta/staging/release.env ]]; then
    if [[ "$stage_web_running" == true ]]; then
      podman compose --env-file /etc/contexta/staging/release.env \
        -f "$DEPLOY_ROOT/compose/staging.yml" up -d web >/dev/null || true
    fi
    if [[ "$stage_worker_running" == true ]]; then
      podman compose --env-file /etc/contexta/staging/release.env \
        -f "$DEPLOY_ROOT/compose/staging.yml" --profile manual-worker up -d worker >/dev/null || true
    fi
  fi
}

cleanup() {
  resume_staging
  if [[ -d "$temporary_dir" ]]; then
    rm -rf -- "$temporary_dir"
  fi
}
trap cleanup EXIT

if [[ "$import_image" == false && -s /etc/contexta/staging/release.env ]]; then
  podman compose --env-file /etc/contexta/staging/release.env \
    -f "$DEPLOY_ROOT/compose/staging.yml" --profile manual-worker stop web worker || true
fi

tar -xzf "$archive" --strip-components=1 --no-same-owner --no-same-permissions -C "$temporary_dir"
install -d -m 700 "$temporary_dir/.prebuilt"
tar -xzf "$build_archive" --no-same-owner -C "$temporary_dir/.prebuilt"

if [[ "$import_image" == true ]]; then
  podman load --input "$image_archive"
  image_id="sha256:$(podman image inspect --format '{{.Id}}' "$expected_image_id" | sed 's/^sha256://')"
  actual_version="$(podman image inspect --format '{{index .Labels "org.opencontainers.image.version"}}' "$image_id")"
  actual_commit="$(podman image inspect --format '{{index .Labels "org.opencontainers.image.revision"}}' "$image_id")"
  actual_platform="$(podman image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")"
  if [[ "$image_id" != "$expected_image_id" || "$actual_version" != "$version" ||
        "$actual_commit" != "$commit" || "$actual_platform" != "$image_platform" ]]; then
    printf 'Imported image does not match the release identity or target platform.\n' >&2
    exit 1
  fi
else
  podman build \
    --format=docker \
    --pull=never \
    --memory=1408m \
    --cpu-period=100000 \
    --cpu-quota=150000 \
    --label "org.opencontainers.image.version=$version" \
    --label "org.opencontainers.image.revision=$commit" \
    --label 'org.opencontainers.image.source=https://github.com/Olsondy/contexta-server' \
    --build-arg "NODE_IMAGE=$node_image" \
    --build-arg "NPM_REGISTRY=$npm_registry" \
    --tag "localhost/contexta-server:$version" \
    --file "$temporary_dir/Containerfile" \
    "$temporary_dir"

  image_id="$(podman image inspect --format '{{.Id}}' "localhost/contexta-server:$version")"
  # Podman 4.9 prints the bare hex ID; the release.env contract and later scripts use sha256:<hex>.
  image_id="sha256:${image_id#sha256:}"
fi

if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  printf 'Built image did not return an immutable sha256 image ID.\n' >&2
  exit 1
fi

mv "$temporary_dir" "$release_dir"
temporary_dir=''
printf 'CONTEXTA_APPLICATION_IMAGE=%s\nCONTEXTA_APPLICATION_VERSION=%s\nCONTEXTA_APPLICATION_COMMIT=%s\n' \
  "$image_id" "$version" "$commit" > "$release_dir/release.env"
chmod 600 "$release_dir/release.env"

trap - EXIT
resume_staging

printf 'Release image prepared and recorded at %s\n' "$release_dir"
printf 'Immutable application image: %s\n' "$image_id"
