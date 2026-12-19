#!/usr/bin/env bash
# Installs the pinned fonts the server draws titled wordbook covers and share images with (ADR 0119).
#
#   install-render-fonts.sh [target-directory] [--from <directory-with-font-files>]
#
# Without --from the files are downloaded from the public assets origin. Hosts that cannot reach it
# should copy the three files there first and pass that directory with --from. Both sources are
# verified against the pinned SHA-256 before they replace the installed files.
set -euo pipefail

# To update: publish the new file under a new name, record its checksum here, and review the change.
RENDER_FONTS_BASE_URL="${RENDER_FONTS_BASE_URL:-https://assets.mycontexta.com/fonts}"
FONTS=(
  "satoshi-latin-500-normal.woff2:d492ce178ab9042bd6bcad1b9ef49b1436ba5f4f833dee4a7a2ed94e9d8c922e"
  "satoshi-latin-700-normal.woff2:6f979e75eb9d6de6af2eacc0c72fd2cbe613922b27db92217dd204c8080de930"
  "tsanger-yuyang-W05-700.woff2:2b6f8dd7e9503cd060d3281bca53f306f6b68a1d5454a4c468ec0057c49785b1"
)

target="/srv/contexta/state/fonts"
source_directory=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --from)
      source_directory="${2:-}"
      [[ -n "$source_directory" ]] || { printf -- '--from needs a directory\n' >&2; exit 2; }
      shift 2
      ;;
    -*)
      printf 'Unknown option: %s\n' "$1" >&2
      exit 2
      ;;
    *)
      target="$1"
      shift
      ;;
  esac
done

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

mkdir -p "$target"
staging="$(mktemp -d "$target/.install.XXXXXX")"
trap 'rm -rf "$staging"' EXIT

for entry in "${FONTS[@]}"; do
  file="${entry%%:*}"
  expected="${entry#*:}"
  if [[ -n "$source_directory" ]]; then
    cp "$source_directory/$file" "$staging/$file"
  else
    curl -fsSL --retry 3 --max-time 300 -o "$staging/$file" "$RENDER_FONTS_BASE_URL/$file"
  fi
  actual="$(sha256_of "$staging/$file")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'SHA-256 mismatch for %s: expected %s, got %s\n' "$file" "$expected" "$actual" >&2
    exit 1
  fi
done

for entry in "${FONTS[@]}"; do
  file="${entry%%:*}"
  chmod 644 "$staging/$file"
  mv -f "$staging/$file" "$target/$file"
done
printf 'Installed %d render fonts into %s\n' "${#FONTS[@]}" "$target"
