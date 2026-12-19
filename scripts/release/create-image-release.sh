#!/usr/bin/env bash
set -euo pipefail

# Assemble a verified compiled release in a Linux/amd64 builder, then add a portable image
# archive to its existing manifest. No deployment pointers or services are changed.
if [[ $# != 4 ]]; then
  printf 'Usage: %s <release.tar.gz> <release.sha256> <release.manifest> <images.env>\n' "$0" >&2
  exit 2
fi
if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  printf 'Image packaging requires Linux/amd64 (for example WSL Ubuntu 24.04).\n' >&2
  exit 1
fi

archive="$(realpath "$1")"
checksum_file="$(realpath "$2")"
manifest_file="$(realpath "$3")"
images_env="$(realpath "$4")"
script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
output_dir="$(dirname "$archive")"
version="$(sed -n 's/^VERSION=//p' "$manifest_file")"
if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  printf 'Invalid release version.\n' >&2
  exit 1
fi
image_name="contexta-server-$version-image.tar.gz"
image_archive="$output_dir/$image_name"
if [[ -e "$image_archive" ]]; then
  printf 'Image archive already exists; retain the immutable release: %s\n' "$image_archive" >&2
  exit 1
fi
if [[ -e /etc/contexta/staging/release.env || -e /etc/contexta/production/release.env ]]; then
  printf 'Run image packaging on a build machine, not a deployment host.\n' >&2
  exit 1
fi

build_root="$(mktemp -d "$output_dir/.image-build-XXXXXX")"
trap 'rm -rf -- "$build_root"' EXIT
mkdir -p "$build_root/state" "$build_root/releases"
CONTEXTA_STATE_ROOT="$build_root" CONTEXTA_IMAGES_ENV="$images_env" \
  bash "$script_root/deploy/build-release.sh" "$archive" "$checksum_file" "$manifest_file" --assemble

commit="$(sed -n 's/^COMMIT=//p' "$manifest_file")"
image_id="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$build_root/releases/$version-$commit/release.env")"
platform="$(podman image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")"
if [[ "$platform" != linux/amd64 ]]; then
  printf 'Refusing to package an image for an unexpected platform: %s\n' "$platform" >&2
  exit 1
fi
# Docker archive preserves the HEALTHCHECK from the Docker-format image.
podman save --format docker-archive "$image_id" | gzip > "$build_root/$image_name"
image_checksum="$(sha256sum "$build_root/$image_name" | awk '{print $1}')"
# Preserve the source/build identity; replace only prior image transport metadata.
awk -v asset="$image_name" '$2 != asset' "$checksum_file" > "$build_root/checksums"
printf '%s  %s\n' "$image_checksum" "$image_name" >> "$build_root/checksums"
sed '/^IMAGE_\(ASSET\|SHA256\|ID\|PLATFORM\)=/d' "$manifest_file" > "$build_root/manifest"
printf 'IMAGE_ASSET=%s\nIMAGE_SHA256=%s\nIMAGE_ID=%s\nIMAGE_PLATFORM=%s\n' \
  "$image_name" "$image_checksum" "$image_id" "$platform" >> "$build_root/manifest"
mv "$build_root/$image_name" "$image_archive"
mv "$build_root/checksums" "$checksum_file"
mv "$build_root/manifest" "$manifest_file"
printf 'Image asset created: %s\nImmutable application image: %s\n' "$image_archive" "$image_id"

# Only prune after the exported archive and metadata have been written and verified.
if [[ "$(sha256sum "$image_archive" | awk '{print $1}')" != "$image_checksum" ]]; then
  printf 'Exported image archive failed its SHA-256 verification; images were retained.\n' >&2
  exit 1
fi
if ! node "$script_root/release/prune-builder-images.mjs" "$image_id"; then
  printf 'Warning: builder image cleanup was incomplete; the release assets are intact.\n' >&2
fi
if ! node "$script_root/release/prune-builder-assets.mjs" "$output_dir" "$version"; then
  printf 'Warning: builder release asset cleanup was incomplete.\n' >&2
fi
