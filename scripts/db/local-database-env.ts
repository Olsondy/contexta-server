import { existsSync, readFileSync } from 'node:fs'
import dotenv from 'dotenv'

export const LOCAL_DATABASE_ENV_FILE = '.local/database.env'
export const LEGACY_MIGRATION_ENV_FILE = '.env.migration.local'

/** Read local database credentials without injecting any keys into process.env. */
export function readLocalDatabaseEnv(file = LOCAL_DATABASE_ENV_FILE): Record<string, string> {
  return existsSync(file) ? dotenv.parse(readFileSync(file)) : {}
}

/** Resolve only the migration URL, preferring the explicitly supplied process environment. */
export function resolveMigrationDatabaseUrl(file = LOCAL_DATABASE_ENV_FILE): string | undefined {
  const url =
    process.env.MIGRATION_DATABASE_URL ?? readLocalDatabaseEnv(file).MIGRATION_DATABASE_URL
  if (
    url === undefined &&
    file === LOCAL_DATABASE_ENV_FILE &&
    existsSync(LEGACY_MIGRATION_ENV_FILE)
  ) {
    throw new Error(
      `Merge .env.database${'.local'} and ${LEGACY_MIGRATION_ENV_FILE} into ${LOCAL_DATABASE_ENV_FILE}; see scripts/db/README.md.`,
    )
  }
  return url
}
