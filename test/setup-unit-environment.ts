// Unit tests never reach a database or Better Auth, but some import modules that read the
// server environment when loaded. Fill only what the shell lacks, so a developer's real values
// still win; the database URL points at a closed port, so an accidental query fails fast
// instead of reaching a real database.
process.env.DATABASE_URL ??= 'postgres://unit-tests@127.0.0.1:1/unit_tests_have_no_database'
process.env.BETTER_AUTH_SECRET ??= 'unit-tests-placeholder-secret-at-least-32-characters'
