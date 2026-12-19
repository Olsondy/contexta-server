#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ADMIN_EXAMPLE_PATH='deploy/host/admin-bootstrap.env.example'
EXAMPLE="$PROJECT_ROOT/$ADMIN_EXAMPLE_PATH"
EXPECTED_PASSWORD='ADMIN_BOOTSTRAP_PASSWORD=change-me-with-at-least-12-characters'
EXPECTED_EMAIL='ADMIN_BOOTSTRAP_EMAIL=admin@example.com'
REQUIRED_TEMPLATES=(
  .env.example
  deploy/env/staging.runtime.env.example
  deploy/env/staging.migration.env.example
  deploy/env/production.runtime.env.example
  deploy/env/production.migration.env.example
)

fail() {
  printf 'pre-commit blocked: %s\n' "$1" >&2
  exit 1
}

for template in "${REQUIRED_TEMPLATES[@]}"; do
  [ -f "$PROJECT_ROOT/$template" ] || fail "$template is missing; restore the tracked template"
done

[ -f "$EXAMPLE" ] || fail "$ADMIN_EXAMPLE_PATH is missing"

password_count="$(grep -cE '^ADMIN_BOOTSTRAP_PASSWORD=' "$EXAMPLE" || true)"
[ "$password_count" = '1' ] ||
  fail "$ADMIN_EXAMPLE_PATH must keep exactly one ADMIN_BOOTSTRAP_PASSWORD placeholder line"

grep -qFx "$EXPECTED_PASSWORD" "$EXAMPLE" ||
  fail "do not put a real password in $ADMIN_EXAMPLE_PATH; restore the placeholder and use .local/admin-bootstrap.env"

email_count="$(grep -cE '^ADMIN_BOOTSTRAP_EMAIL=' "$EXAMPLE" || true)"
[ "$email_count" = '1' ] ||
  fail "$ADMIN_EXAMPLE_PATH must keep exactly one ADMIN_BOOTSTRAP_EMAIL placeholder line"

grep -qFx "$EXPECTED_EMAIL" "$EXAMPLE" ||
  fail "do not put a real admin email in $ADMIN_EXAMPLE_PATH; restore the placeholder and use .local/admin-bootstrap.env"

# .gitignore already hides these files; this catches `git add -f`.
staged_secret="$(
  git -C "$PROJECT_ROOT" diff --cached --name-only --diff-filter=ACMR |
    awk '/^\.local\// || (/(^|\/)\.env[^\/]*$/ && !/\.example$/) { if (!found) { print; found = 1 } }'
)"
if [ -n "$staged_secret" ]; then
  fail "$staged_secret holds local configuration or credentials; unstage it with git restore --staged"
fi

exit 0
