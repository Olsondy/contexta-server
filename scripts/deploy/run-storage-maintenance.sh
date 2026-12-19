#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"

if [[ "$(id -un)" != contexta ]]; then
  printf 'Run storage maintenance as the dedicated contexta user.\n' >&2
  exit 1
fi

for environment in staging production; do
  release_env="/etc/contexta/$environment/release.env"
  if [[ ! -s "$release_env" ]]; then
    printf 'Skipping %s: no deployed Application Release.\n' "$environment"
    continue
  fi
  podman compose --env-file "$release_env" \
    -f "$DEPLOY_ROOT/compose/$environment.yml" \
    --profile operations run --rm --no-deps storage-ops
done
