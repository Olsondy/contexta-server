import { readFile } from 'node:fs/promises'
import dotenv from 'dotenv'
import postgres from 'postgres'
import { resolveMigrationDatabaseUrl } from './local-database-env'

dotenv.config({ quiet: true })
const connection = resolveMigrationDatabaseUrl()
if (!connection)
  throw new Error('MIGRATION_DATABASE_URL is required; never use the application role')
const target = new URL(connection)
if (
  process.argv.slice(2).length > 0 ||
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  ['staging', 'production'].includes(process.env.APP_ENV ?? '') ||
  !['/contexta', '/contexta_test'].includes(target.pathname)
) {
  throw new Error('Structure-only upgrade requires the local contexta development/test database')
}

const sql = postgres(connection, { max: 1, prepare: false, onnotice: () => {} })
try {
  const [owner] = await sql`
    select pg_get_userbyid(nspowner) = current_user as permitted
    from pg_namespace where nspname = 'public'`
  if (!owner?.permitted) throw new Error('Use the database schema owner/migrator for DDL')
  await sql.unsafe(await readFile('scripts/db/upgrade-content-theme-structure.sql', 'utf8'))
  console.info(`Content theme structure upgraded: ${target.hostname}${target.pathname}`)
  console.info('Historical ownership and migration ledger unchanged; no baseline migrations run')
} finally {
  await sql.end()
}
