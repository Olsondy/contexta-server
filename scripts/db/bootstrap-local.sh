#!/usr/bin/env bash
set -euo pipefail

umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# Role passwords and MIGRATION_DATABASE_URL share one Git-ignored file that Web and Worker
# never load (ADR 0005). The test database bootstrap points all three files at .env.test.local.
LOCAL_DATABASE_ENV_FILE="$PROJECT_ROOT/.local/database.env"
SECRETS_FILE="${CONTEXTA_SECRETS_FILE:-$LOCAL_DATABASE_ENV_FILE}"
RUNTIME_ENV_FILE="${CONTEXTA_RUNTIME_ENV_FILE:-$PROJECT_ROOT/.env}"
MIGRATION_ENV_FILE="${CONTEXTA_MIGRATION_ENV_FILE:-$LOCAL_DATABASE_ENV_FILE}"

# Older checkouts kept these credentials in root files. Bootstrapping without them would
# generate new passwords and ALTER ROLE on a database other checkouts may share.
if [[ -z "${CONTEXTA_SECRETS_FILE:-}" && ! -f "$LOCAL_DATABASE_ENV_FILE" ]]; then
  for legacy_file in .env.database.local .env.migration.local; do
    if [[ -f "$PROJECT_ROOT/$legacy_file" ]]; then
      printf 'Found legacy %s but no .local/database.env.\n' "$legacy_file" >&2
      printf 'Merge the old credential files first (see "Upgrading an existing local setup" in scripts/db/README.md):\n' >&2
      printf '  mkdir -p .local && { cat .env.database.local; echo; cat .env.migration.local; } > .local/database.env\n' >&2
      printf '  chmod 600 .local/database.env && rm .env.database.local .env.migration.local\n' >&2
      exit 1
    fi
  done
fi

DATABASE_NAME="${CONTEXTA_DATABASE_NAME:-contexta}"
MIGRATOR_ROLE="${CONTEXTA_MIGRATOR_ROLE:-contexta_migrator}"
APP_ROLE="${CONTEXTA_APP_ROLE:-contexta_app}"
READER_ROLE="${CONTEXTA_MCP_READER_ROLE:-contexta_mcp_reader}"
DATABASE_HOST="${CONTEXTA_DATABASE_HOST:-127.0.0.1}"
DATABASE_PORT="${CONTEXTA_DATABASE_PORT:-5432}"
CLONE_DATABASE_FROM="${CONTEXTA_CLONE_DATABASE_FROM:-}"
CLONE_OWNER_FROM="${CONTEXTA_CLONE_OWNER_FROM:-}"
CLONE_APP_ROLE_FROM="${CONTEXTA_CLONE_APP_ROLE_FROM:-}"
CLONE_READER_ROLE_FROM="${CONTEXTA_CLONE_READER_ROLE_FROM:-}"

validate_identifier() {
  local value="$1"
  local label="$2"

  if [[ ! "$value" =~ ^[a-z_][a-z0-9_]*$ ]]; then
    printf 'Invalid %s: %s\n' "$label" "$value" >&2
    exit 1
  fi
}

find_postgres_bin() {
  if [[ -n "${POSTGRES_BIN:-}" && -x "${POSTGRES_BIN}/psql" ]]; then
    printf '%s\n' "$POSTGRES_BIN"
    return
  fi

  local formula
  for formula in postgresql@17 postgresql@16 postgresql@15 postgresql@14 postgresql; do
    if brew list --versions "$formula" >/dev/null 2>&1; then
      local prefix
      prefix="$(brew --prefix "$formula")"
      if [[ -x "$prefix/bin/psql" ]]; then
        printf '%s\n' "$prefix/bin"
        return
      fi
    fi
  done

  printf 'No supported Homebrew PostgreSQL installation was found.\n' >&2
  exit 1
}

upsert_env_file() {
  local target="$1"
  shift

  python3 - "$target" "$@" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
updates = dict(item.split("=", 1) for item in sys.argv[2:])
lines = path.read_text().splitlines() if path.exists() else []
seen = set()
result = []

for line in lines:
    if line and not line.lstrip().startswith("#") and "=" in line:
        key = line.split("=", 1)[0]
        if key in updates:
            result.append(f"{key}={updates[key]}")
            seen.add(key)
            continue
    result.append(line)

if result and result[-1] != "":
    result.append("")

for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")

path.write_text("\n".join(result).rstrip() + "\n")
path.chmod(0o600)
PY
}

harden_tcp_authentication() {
  local data_directory
  data_directory="$($PSQL -d postgres -Atqc 'show data_directory')"
  local hba_file="$data_directory/pg_hba.conf"

  python3 - "$hba_file" <<'PY'
from pathlib import Path
import re
import sys

path = Path(sys.argv[1])
text = path.read_text()
patterns = [
    (r"^(host\s+all\s+all\s+127\.0\.0\.1/32\s+)trust(\s*(?:#.*)?)$", r"\1scram-sha-256\2"),
    (r"^(host\s+all\s+all\s+::1/128\s+)trust(\s*(?:#.*)?)$", r"\1scram-sha-256\2"),
]

updated = text
for pattern, replacement in patterns:
    updated = re.sub(pattern, replacement, updated, flags=re.MULTILINE)

if updated != text:
    backup = path.with_suffix(path.suffix + ".contexta-backup")
    if not backup.exists():
        backup.write_text(text)
    path.write_text(updated)
PY

  "$PG_CTL" reload -D "$data_directory" >/dev/null
}

validate_identifier "$DATABASE_NAME" "database name"
validate_identifier "$MIGRATOR_ROLE" "migrator role"
validate_identifier "$APP_ROLE" "application role"
validate_identifier "$READER_ROLE" "MCP reader role"
if [[ -n "$CLONE_DATABASE_FROM" ]]; then
  validate_identifier "$CLONE_DATABASE_FROM" "source database name"
  validate_identifier "$CLONE_OWNER_FROM" "source database owner"
  validate_identifier "$CLONE_APP_ROLE_FROM" "source application role"
  validate_identifier "$CLONE_READER_ROLE_FROM" "source MCP reader role"
fi

PG_BIN="$(find_postgres_bin)"
PSQL="$PG_BIN/psql"
CREATEDB="$PG_BIN/createdb"
PG_CTL="$PG_BIN/pg_ctl"
PG_ISREADY="$PG_BIN/pg_isready"

if ! "$PG_ISREADY" -h "$DATABASE_HOST" -p "$DATABASE_PORT" >/dev/null 2>&1; then
  printf 'PostgreSQL is not accepting connections at %s:%s.\n' "$DATABASE_HOST" "$DATABASE_PORT" >&2
  exit 1
fi

if [[ "${ROTATE_PASSWORDS:-0}" == "1" ]]; then
  rm -f "$SECRETS_FILE"
fi

mkdir -p "$(dirname "$SECRETS_FILE")" "$(dirname "$MIGRATION_ENV_FILE")"

# Upsert keeps MIGRATION_DATABASE_URL or runtime keys that already share the file.
if ! grep -qs '^CONTEXTA_MIGRATOR_PASSWORD=' "$SECRETS_FILE"; then
  upsert_env_file "$SECRETS_FILE" \
    "CONTEXTA_DATABASE_NAME=$DATABASE_NAME" \
    "CONTEXTA_DATABASE_HOST=$DATABASE_HOST" \
    "CONTEXTA_DATABASE_PORT=$DATABASE_PORT" \
    "CONTEXTA_MIGRATOR_ROLE=$MIGRATOR_ROLE" \
    "CONTEXTA_MIGRATOR_PASSWORD=$(openssl rand -hex 24)" \
    "CONTEXTA_APP_ROLE=$APP_ROLE" \
    "CONTEXTA_APP_PASSWORD=$(openssl rand -hex 24)" \
    "CONTEXTA_MCP_READER_ROLE=$READER_ROLE" \
    "CONTEXTA_MCP_READER_PASSWORD=$(openssl rand -hex 24)"
fi

# shellcheck disable=SC1090
source "$SECRETS_FILE"

TEMP_PSQL="$(mktemp)"
trap 'rm -f "$TEMP_PSQL"' EXIT
cat >"$TEMP_PSQL" <<EOF
\\set migrator_role '$CONTEXTA_MIGRATOR_ROLE'
\\set migrator_password '$CONTEXTA_MIGRATOR_PASSWORD'
\\set app_role '$CONTEXTA_APP_ROLE'
\\set app_password '$CONTEXTA_APP_PASSWORD'
\\set reader_role '$CONTEXTA_MCP_READER_ROLE'
\\set reader_password '$CONTEXTA_MCP_READER_PASSWORD'
\\i '$SCRIPT_DIR/001-roles.sql'
EOF
"$PSQL" -d postgres -f "$TEMP_PSQL" >/dev/null

DID_CLONE_DATABASE=0
if [[ "$($PSQL -d postgres -Atqc "SELECT 1 FROM pg_database WHERE datname = '$CONTEXTA_DATABASE_NAME'")" != "1" ]]; then
  if [[ -n "$CLONE_DATABASE_FROM" ]]; then
    "$CREATEDB" --owner="$CONTEXTA_MIGRATOR_ROLE" --template="$CLONE_DATABASE_FROM" "$CONTEXTA_DATABASE_NAME"
    DID_CLONE_DATABASE=1
  else
    "$CREATEDB" --owner="$CONTEXTA_MIGRATOR_ROLE" "$CONTEXTA_DATABASE_NAME"
  fi
fi

cat >"$TEMP_PSQL" <<EOF
\\set database_name '$CONTEXTA_DATABASE_NAME'
\\set migrator_role '$CONTEXTA_MIGRATOR_ROLE'
\\set app_role '$CONTEXTA_APP_ROLE'
\\set reader_role '$CONTEXTA_MCP_READER_ROLE'
\\i '$SCRIPT_DIR/002-database-access.sql'
EOF
"$PSQL" -d postgres -f "$TEMP_PSQL" >/dev/null

if [[ "$DID_CLONE_DATABASE" == "1" ]]; then
  cat >"$TEMP_PSQL" <<EOF
\\set source_owner '$CLONE_OWNER_FROM'
\\set source_app_role '$CLONE_APP_ROLE_FROM'
\\set source_reader_role '$CLONE_READER_ROLE_FROM'
\\set migrator_role '$CONTEXTA_MIGRATOR_ROLE'
SELECT format('REASSIGN OWNED BY %I TO %I', :'source_owner', :'migrator_role')
\\gexec
SELECT format('DROP OWNED BY %I', :'source_app_role')
\\gexec
SELECT format('DROP OWNED BY %I', :'source_reader_role')
\\gexec
SELECT format('DROP OWNED BY %I', :'source_owner')
\\gexec
EOF
  "$PSQL" -d "$CONTEXTA_DATABASE_NAME" -f "$TEMP_PSQL" >/dev/null
fi

cat >"$TEMP_PSQL" <<EOF
\\set migrator_role '$CONTEXTA_MIGRATOR_ROLE'
\\set app_role '$CONTEXTA_APP_ROLE'
\\set reader_role '$CONTEXTA_MCP_READER_ROLE'
\\i '$SCRIPT_DIR/003-schema-access.sql'
EOF
"$PSQL" -d "$CONTEXTA_DATABASE_NAME" -f "$TEMP_PSQL" >/dev/null

harden_tcp_authentication

APP_DATABASE_URL="postgres://$CONTEXTA_APP_ROLE:$CONTEXTA_APP_PASSWORD@$CONTEXTA_DATABASE_HOST:$CONTEXTA_DATABASE_PORT/$CONTEXTA_DATABASE_NAME"
MIGRATION_DATABASE_URL="postgres://$CONTEXTA_MIGRATOR_ROLE:$CONTEXTA_MIGRATOR_PASSWORD@$CONTEXTA_DATABASE_HOST:$CONTEXTA_DATABASE_PORT/$CONTEXTA_DATABASE_NAME"

if [[ -z "${BETTER_AUTH_SECRET:-}" && -f "$RUNTIME_ENV_FILE" ]]; then
  BETTER_AUTH_SECRET="$(python3 - "$RUNTIME_ENV_FILE" <<'PY'
from pathlib import Path
import sys

for line in Path(sys.argv[1]).read_text().splitlines():
    if line.startswith("BETTER_AUTH_SECRET="):
        print(line.split("=", 1)[1])
        break
PY
)"
fi
BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:-$(openssl rand -base64 48 | tr -d '\n')}"

upsert_env_file "$RUNTIME_ENV_FILE" \
  "APP_ENV=local" \
  "DATABASE_URL=$APP_DATABASE_URL" \
  "DATABASE_MAX_CONNECTIONS=10" \
  "LOG_LEVEL=info" \
  "BETTER_AUTH_URL=http://127.0.0.1:3100" \
  "BETTER_AUTH_SECRET=$BETTER_AUTH_SECRET" \
  "WORKER_ID=contexta-worker" \
  "WORKER_POLL_INTERVAL_MS=1000" \
  "WORKER_CONCURRENCY=4" \
  "OBJECT_STORAGE_BACKEND=local" \
  "OBJECT_STORAGE_LOCAL_ROOT=.local/object-storage"

upsert_env_file "$MIGRATION_ENV_FILE" \
  "MIGRATION_DATABASE_URL=$MIGRATION_DATABASE_URL"

cd "$PROJECT_ROOT"
# Pass the URL explicitly so the migration never falls back to another database's env file.
MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" pnpm db:migrate

# Apply grants to objects created by the migration as well as future defaults.
cat >"$TEMP_PSQL" <<EOF
\\set migrator_role '$CONTEXTA_MIGRATOR_ROLE'
\\set app_role '$CONTEXTA_APP_ROLE'
\\set reader_role '$CONTEXTA_MCP_READER_ROLE'
\\i '$SCRIPT_DIR/003-schema-access.sql'
EOF
"$PSQL" -d "$CONTEXTA_DATABASE_NAME" -f "$TEMP_PSQL" >/dev/null

printf 'Local PostgreSQL bootstrap completed.\n'
printf 'Database: %s\n' "$CONTEXTA_DATABASE_NAME"
printf 'Runtime role: %s\n' "$CONTEXTA_APP_ROLE"
printf 'Migration role: %s\n' "$CONTEXTA_MIGRATOR_ROLE"
printf 'MCP read-only role: %s\n' "$CONTEXTA_MCP_READER_ROLE"
printf 'Credentials were saved to Git-ignored local environment files.\n'
