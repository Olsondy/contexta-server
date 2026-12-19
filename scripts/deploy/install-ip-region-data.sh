#!/usr/bin/env bash
# Installs the pinned ip2region xdb files used to resolve learner login locations (ADR 0072).
#
#   install-ip-region-data.sh [target-directory] [--from <directory-with-xdb-files>]
#
# Without --from the files are downloaded from GitHub. Hosts that cannot reach GitHub should
# download the two files elsewhere and pass that directory with --from. Both sources are
# verified against the pinned SHA-256 before they replace the installed files.
set -euo pipefail

# To update: pick a newer upstream commit, record both checksums here, and review the change.
IP2REGION_COMMIT=1bf6cabfb63c1a14af0971749c2120a3e5c77d72
IP2REGION_V4_SHA256=27ecba8c9a6d5e3b280aedbe7ee15c65372b179fbd0dad3845d8c608f2fcace1
IP2REGION_V6_SHA256=939f6b46bd2b8bec3cf7c5ceb8ba782266ae9b1f35b5ba7916700dec0b7506ed
IP2REGION_BASE_URL="${IP2REGION_BASE_URL:-https://raw.githubusercontent.com/lionsoul2014/ip2region}"

target="/srv/contexta/state/ip2region"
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

for entry in "ip2region_v4.xdb:$IP2REGION_V4_SHA256" "ip2region_v6.xdb:$IP2REGION_V6_SHA256"; do
  file="${entry%%:*}"
  expected="${entry#*:}"
  if [[ -n "$source_directory" ]]; then
    cp "$source_directory/$file" "$staging/$file"
  else
    curl -fsSL --retry 3 --max-time 600 -o "$staging/$file" \
      "$IP2REGION_BASE_URL/$IP2REGION_COMMIT/data/$file"
  fi
  actual="$(sha256_of "$staging/$file")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'SHA-256 mismatch for %s: expected %s, got %s\n' "$file" "$expected" "$actual" >&2
    exit 1
  fi
done

for file in ip2region_v4.xdb ip2region_v6.xdb; do
  chmod 644 "$staging/$file"
  mv -f "$staging/$file" "$target/$file"
done
printf 'Installed ip2region data from commit %s into %s\n' "$IP2REGION_COMMIT" "$target"
printf 'Restart the web containers so running processes reopen the new files.\n'
