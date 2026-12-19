#!/usr/bin/env bash
set -euo pipefail

environment="${1:-}"
admin_env="${2:-}"
if [[ "$environment" != staging && "$environment" != production ]] || [[ -z "$admin_env" ]]; then
  printf 'Usage: %s <staging|production> </absolute/path/admin-bootstrap.env>\n' "$0" >&2
  exit 2
fi
if [[ ! -s "$admin_env" || "$admin_env" != /* ]]; then
  printf 'Admin bootstrap input must be a non-empty absolute path.\n' >&2
  exit 1
fi

mode="$(stat -c '%a' "$admin_env")"
if (( (8#$mode & 077) != 0 )); then
  printf 'Admin bootstrap input must not be accessible by group or others (mode %s).\n' "$mode" >&2
  exit 1
fi
if grep -Eqi 'admin@example\.com|change-me|replace-with' "$admin_env"; then
  printf 'Admin bootstrap input still contains an example placeholder.\n' >&2
  exit 1
fi

release_env="/etc/contexta/$environment/release.env"
runtime_env="/etc/contexta/$environment/runtime.env"
if [[ ! -s "$release_env" || ! -s "$runtime_env" ]]; then
  printf 'Deploy the environment before bootstrapping its administrator.\n' >&2
  exit 1
fi

image_id="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$release_env")"
if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || ! podman image exists "$image_id"; then
  printf 'The deployed application image is missing or invalid.\n' >&2
  exit 1
fi

podman run --rm \
  --name "contexta-$environment-admin-bootstrap" \
  --network contexta-backend \
  --env-file "$runtime_env" \
  --env-file "$admin_env" \
  --read-only \
  --tmpfs /tmp:size=64m,mode=1777 \
  --memory 384m \
  --cpus 0.5 \
  --pids-limit 128 \
  --security-opt no-new-privileges \
  "$image_id" node dist/ops/admin/bootstrap-admin.js

temporary_env="$(mktemp "${admin_env}.scrub-XXXXXX")"
sed 's/^ADMIN_BOOTSTRAP_PASSWORD=.*/ADMIN_BOOTSTRAP_PASSWORD=/' "$admin_env" > "$temporary_env"
chmod 600 "$temporary_env"
mv "$temporary_env" "$admin_env"

printf 'Administrator bootstrap completed; the password value was removed from %s.\n' "$admin_env"
