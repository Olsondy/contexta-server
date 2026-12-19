#!/usr/bin/env bash
set -euo pipefail

environment="${1:-}"
admin_email="${2:-}"
mode="${3:-}"
if [[ "$environment" != staging && "$environment" != production ]] || [[ -z "$admin_email" ]] ||
  [[ -n "$mode" && "$mode" != --apply ]]; then
  printf 'Usage: %s <staging|production> <admin-email> [--apply]\n' "$0" >&2
  printf 'Without --apply only the plan is printed.\n' >&2
  exit 2
fi

release_env="/etc/contexta/$environment/release.env"
runtime_env="/etc/contexta/$environment/runtime.env"
if [[ ! -s "$release_env" || ! -s "$runtime_env" ]]; then
  printf 'Deploy the environment and run its migration before initializing reward parameters.\n' >&2
  exit 1
fi

image_id="$(sed -n 's/^CONTEXTA_APPLICATION_IMAGE=//p' "$release_env")"
if [[ ! "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || ! podman image exists "$image_id"; then
  printf 'The deployed application image is missing or invalid.\n' >&2
  exit 1
fi

# Fills only parameters that are still missing, through the admin Services and their audit log.
podman run --rm \
  --name "contexta-$environment-reward-parameters" \
  --network contexta-backend \
  --env-file "$runtime_env" \
  --env "REWARD_INIT_ADMIN_EMAIL=$admin_email" \
  --read-only \
  --tmpfs /tmp:size=64m,mode=1777 \
  --memory 384m \
  --cpus 0.5 \
  --pids-limit 128 \
  --security-opt no-new-privileges \
  "$image_id" node dist/ops/rewards/initialize-parameters.js ${mode:+"$mode"}
