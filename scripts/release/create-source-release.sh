#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s <vX.Y.Z> [output-directory]\n' "$0" >&2
  exit 2
}

# The 4GB release host cannot run `next build`, so the developer machine compiles the
# tagged source once. Native modules are not shipped: the server installs Linux
# production dependencies from the lockfile while assembling the image.
RELEASE_NODE_MAJOR=22

version="${1:-}"
output_dir="${2:-dist/releases}"

if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  usage
fi

project_root="$(git rev-parse --show-toplevel)"
cd "$project_root"

if [[ -n "$(git status --porcelain)" ]]; then
  printf 'Refusing to package a dirty worktree. Commit and tag the exact release first.\n' >&2
  exit 1
fi

if ! git rev-parse --verify --quiet "refs/tags/$version^{commit}" >/dev/null; then
  printf 'Release tag does not exist: %s\n' "$version" >&2
  exit 1
fi

head_commit="$(git rev-parse HEAD)"
tag_commit="$(git rev-parse "refs/tags/$version^{commit}")"
if [[ "$head_commit" != "$tag_commit" ]]; then
  printf 'HEAD (%s) does not match %s (%s).\n' "$head_commit" "$version" "$tag_commit" >&2
  exit 1
fi

mkdir -p "$output_dir"
output_dir="$(cd "$output_dir" && pwd)"
asset_name="contexta-server-$version.tar.gz"
asset_path="$output_dir/$asset_name"
checksum_path="$output_dir/contexta-server-$version.sha256"
manifest_path="$output_dir/contexta-server-$version.manifest"

git archive \
  --format=tar.gz \
  --prefix="contexta-server-$version/" \
  --output="$asset_path" \
  "$version"

forbidden_path="$(
  tar -tzf "$asset_path" | awk -F/ '
    {
      name=$NF
      if (name ~ /^\.env($|\.)/ && name !~ /\.example$/) {
        print
        exit
      }
    }
  '
)"
if [[ -n "$forbidden_path" ]]; then
  printf 'Release contains a forbidden environment file: %s\n' "$forbidden_path" >&2
  exit 1
fi

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

node_version="$(node -v)"
if [[ "$node_version" != "v$RELEASE_NODE_MAJOR."* ]]; then
  printf 'Release builds require Node.js %s on PATH (found %s), for example:\n' "$RELEASE_NODE_MAJOR" "$node_version" >&2
  printf '  n exec <installed %s.x version> bash scripts/release/create-source-release.sh %s\n' "$RELEASE_NODE_MAJOR" "$version" >&2
  exit 1
fi

build_asset_name="contexta-server-$version-build.tar.gz"
build_asset_path="$output_dir/$build_asset_name"
build_root="$(mktemp -d)"
trap 'rm -rf "$build_root"' EXIT

# Build from the packaged source, not the working tree, so the compiled output
# matches the source asset exactly and no local .env file can be read.
tar -xzf "$asset_path" -C "$build_root"
source_root="$build_root/contexta-server-$version"
(
  cd "$source_root"
  pnpm install --frozen-lockfile --ignore-scripts
  # Non-secret values only let framework module analysis finish.
  # CSP uses each deployment's validated runtime configuration, not build values.
  APP_ENV=local \
    DATABASE_URL=postgres://build:build@127.0.0.1:5432/build \
    BETTER_AUTH_SECRET=build-only-secret-that-is-never-used-at-runtime \
    CONTENT_GENERATION_MOCK=true \
    pnpm build
)

forbidden_build_path="$(
  find "$source_root/.next/standalone" "$source_root/dist" \( -type f -o -type l \) \
    \( -name '.env' -o -name '.env.*' \) -print -quit
)"
if [[ -n "$forbidden_build_path" ]]; then
  printf 'Build output contains a forbidden environment file: %s\n' "$forbidden_build_path" >&2
  exit 1
fi

# COPYFILE_DISABLE suppresses AppleDouble metadata on macOS; GNU tar needs no extra flag.
COPYFILE_DISABLE=1 tar -czf "$build_asset_path" -C "$source_root" .next/standalone dist

checksum="$(sha256_of "$asset_path")"
build_checksum="$(sha256_of "$build_asset_path")"

printf '%s  %s\n%s  %s\n' "$checksum" "$asset_name" "$build_checksum" "$build_asset_name" > "$checksum_path"
printf 'VERSION=%s\nCOMMIT=%s\nASSET=%s\nSHA256=%s\nBUILD_ASSET=%s\nBUILD_SHA256=%s\nBUILD_NODE=%s\n' \
  "$version" "$tag_commit" "$asset_name" "$checksum" \
  "$build_asset_name" "$build_checksum" "$node_version" > "$manifest_path"

printf 'Release assets created:\n%s\n%s\n%s\n%s\n' \
  "$asset_path" "$build_asset_path" "$checksum_path" "$manifest_path"
