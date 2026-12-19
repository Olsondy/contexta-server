#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
COMPOSE_FILE="${CONTEXTA_INFRA_COMPOSE_FILE:-$DEPLOY_ROOT/compose/infra.yml}"
IMAGES_ENV="${CONTEXTA_IMAGES_ENV:-/etc/contexta/infra/images.env}"
CREDENTIALS_DIR="${CONTEXTA_GARAGE_CREDENTIALS_DIR:-/etc/contexta/infra/garage/keys}"

compose() {
  podman compose --env-file "$IMAGES_ENV" -f "$COMPOSE_FILE" "$@"
}

install -d -m 700 "$CREDENTIALS_DIR"
compose up -d garage

printf 'Waiting for Garage health...\n'
ready=0
for _ in {1..60}; do
  if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:3903/health >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then
  printf 'Garage did not become healthy in time.\n' >&2
  exit 1
fi

garage() {
  compose exec -T garage /garage "$@"
}

for environment in local staging production; do
  for purpose in media transfer; do
    bucket="$environment-$purpose"
    key_name="contexta-$environment-$purpose"
    credentials_file="$CREDENTIALS_DIR/$environment-$purpose.txt"

    if ! garage bucket info "$bucket" >/dev/null 2>&1; then
      garage bucket create "$bucket" >/dev/null
      printf 'Created Garage bucket %s.\n' "$bucket"
    fi

    if ! garage key info "$key_name" >/dev/null 2>&1; then
      umask 077
      garage key create "$key_name" > "$credentials_file"
      chmod 600 "$credentials_file"
      printf 'Created Garage key %s; credentials were saved without printing them.\n' "$key_name"
    elif [[ ! -s "$credentials_file" ]]; then
      printf 'Garage key %s exists but its unrecoverable secret file is missing: %s\n' \
        "$key_name" "$credentials_file" >&2
      printf 'Rotate that key deliberately before continuing.\n' >&2
      exit 1
    fi

    garage bucket allow --read --write "$bucket" --key "$key_name" >/dev/null
  done
done

compose up -d garage-webui
printf 'Garage layout is single-node; six private buckets and six purpose-scoped keys are ready.\n'
printf 'Credentials remain only under %s with mode 600.\n' "$CREDENTIALS_DIR"
