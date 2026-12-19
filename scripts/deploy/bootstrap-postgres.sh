#!/usr/bin/env bash
set -euo pipefail

DEPLOY_ROOT="${CONTEXTA_DEPLOY_ROOT:-/opt/contexta/deploy}"
COMPOSE_FILE="${CONTEXTA_INFRA_COMPOSE_FILE:-$DEPLOY_ROOT/compose/infra.yml}"
IMAGES_ENV="${CONTEXTA_IMAGES_ENV:-/etc/contexta/infra/images.env}"
SECRETS_DIR="${CONTEXTA_POSTGRES_SECRETS_DIR:-/etc/contexta/infra/postgres}"
POSTGRES_ADMIN_ROLE=contexta_postgres_admin

require_file() {
  local path="$1"
  if [[ ! -s "$path" ]]; then
    printf 'Required file is missing or empty: %s\n' "$path" >&2
    exit 1
  fi
}

require_private_file() {
  local path="$1"
  require_file "$path"
  local mode
  mode="$(stat -c '%a' "$path")"
  if (( (8#$mode & 077) != 0 )); then
    printf 'Secret file must not be accessible by group or others: %s (mode %s)\n' "$path" "$mode" >&2
    exit 1
  fi
}

if ! command -v podman >/dev/null 2>&1; then
  printf 'podman is required.\n' >&2
  exit 1
fi

require_file "$COMPOSE_FILE"
require_private_file "$IMAGES_ENV"
require_private_file "$SECRETS_DIR/admin-password"

for environment in staging production; do
  require_private_file "$SECRETS_DIR/$environment-migrator-password"
  require_private_file "$SECRETS_DIR/$environment-app-password"
done

compose() {
  podman compose --env-file "$IMAGES_ENV" -f "$COMPOSE_FILE" "$@"
}

compose up -d postgres

printf 'Waiting for PostgreSQL administrator connections...\n'
ready=0
for _ in {1..60}; do
  if compose exec -T postgres pg_isready -U "$POSTGRES_ADMIN_ROLE" -d postgres >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done

if [[ "$ready" != 1 ]]; then
  printf 'PostgreSQL did not become ready in time.\n' >&2
  exit 1
fi

admin_password="$(<"$SECRETS_DIR/admin-password")"

psql_admin() {
  compose exec -T \
    -e "PGPASSWORD=$admin_password" \
    postgres psql \
    --username "$POSTGRES_ADMIN_ROLE" \
    --no-psqlrc \
    --set ON_ERROR_STOP=on \
    "$@"
}

for environment in staging production; do
  database="contexta_${environment}"
  migrator_role="contexta_${environment}_migrator"
  app_role="contexta_${environment}_app"
  migrator_password="$(<"$SECRETS_DIR/$environment-migrator-password")"
  app_password="$(<"$SECRETS_DIR/$environment-app-password")"

  psql_admin --dbname postgres \
    --set="database=$database" \
    --set="migrator_role=$migrator_role" \
    --set="migrator_password=$migrator_password" \
    --set="app_role=$app_role" \
    --set="app_password=$app_password" <<'SQL'
SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 8',
  :'migrator_role', :'migrator_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_role')
\gexec
SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 8',
  :'migrator_role', :'migrator_password'
)
\gexec
SELECT format('ALTER ROLE %I SET statement_timeout = %L', :'migrator_role', '10min')
\gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 12',
  :'app_role', :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')
\gexec
SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 12',
  :'app_role', :'app_password'
)
\gexec
SELECT format('ALTER ROLE %I SET statement_timeout = %L', :'app_role', '30s')
\gexec

SELECT format('CREATE DATABASE %I OWNER %I', :'database', :'migrator_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'database')
\gexec
SELECT format('ALTER DATABASE %I OWNER TO %I', :'database', :'migrator_role')
\gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'database')
\gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'database', :'migrator_role')
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'database', :'app_role')
\gexec
SQL

  psql_admin --dbname "$database" \
    --set="migrator_role=$migrator_role" \
    --set="app_role=$app_role" <<'SQL'
SELECT format('ALTER SCHEMA public OWNER TO %I', :'migrator_role')
\gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_role')
\gexec
SELECT format(
  'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I',
  :'app_role'
)
\gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_role')
\gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
  :'migrator_role', :'app_role'
)
\gexec
SELECT format(
  'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I',
  :'migrator_role', :'app_role'
)
\gexec
SQL

  printf 'PostgreSQL database and roles are ready for %s.\n' "$environment"
done

unset admin_password migrator_password app_password
