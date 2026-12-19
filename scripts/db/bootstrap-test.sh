#!/usr/bin/env bash
set -euo pipefail

# Creates or refreshes the dedicated integration-test database. It never touches the
# development database: credentials, roles and object storage are all separate.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TEST_ENV_FILE="$PROJECT_ROOT/.env.test.local"

export CONTEXTA_DATABASE_NAME="${CONTEXTA_TEST_DATABASE_NAME:-contexta_test}"
export CONTEXTA_MIGRATOR_ROLE=contexta_test_migrator
export CONTEXTA_APP_ROLE=contexta_test_app
export CONTEXTA_MCP_READER_ROLE=contexta_test_mcp_reader
export CONTEXTA_SECRETS_FILE="$TEST_ENV_FILE"
export CONTEXTA_RUNTIME_ENV_FILE="$TEST_ENV_FILE"
export CONTEXTA_MIGRATION_ENV_FILE="$TEST_ENV_FILE"

bash "$SCRIPT_DIR/bootstrap-local.sh"

python3 - "$TEST_ENV_FILE" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
lines = [
    line
    for line in path.read_text().splitlines()
    if not line.startswith("OBJECT_STORAGE_LOCAL_ROOT=")
]
lines.append("OBJECT_STORAGE_LOCAL_ROOT=.local/test-object-storage")
path.write_text("\n".join(lines) + "\n")
PY

# Integration tests need one administrator; create it once with a throwaway password.
TEST_DATABASE_URL="$(grep '^DATABASE_URL=' "$TEST_ENV_FILE" | cut -d= -f2-)"
ADMIN_EMAIL=integration-admin@contexta.local
ADMIN_COUNT="$(cd "$PROJECT_ROOT" && DATABASE_URL="$TEST_DATABASE_URL" node -e "
const postgres = require('postgres')
const sql = postgres(process.env.DATABASE_URL, { max: 1 })
sql\`select count(*)::int as count from admin_users where email = \${process.argv[1]}\`
  .then(([row]) => { console.log(row.count); return sql.end() })
" "$ADMIN_EMAIL")"
if [[ "$ADMIN_COUNT" == "0" ]]; then
  (
    cd "$PROJECT_ROOT"
    DATABASE_URL="$TEST_DATABASE_URL" \
      ADMIN_BOOTSTRAP_ENV_FILE= \
      ADMIN_BOOTSTRAP_EMAIL="$ADMIN_EMAIL" \
      ADMIN_BOOTSTRAP_NAME="Integration Admin" \
      ADMIN_BOOTSTRAP_PASSWORD="$(openssl rand -base64 24)" \
      ADMIN_BOOTSTRAP_RESET_EXISTING=0 \
      pnpm --silent admin:bootstrap
  )
fi

printf 'Integration test database is ready: %s\n' "$CONTEXTA_DATABASE_NAME"
