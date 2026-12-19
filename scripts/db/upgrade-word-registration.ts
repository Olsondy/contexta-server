import { readFile } from 'node:fs/promises'
import dotenv from 'dotenv'
import postgres from 'postgres'
import { resolveMigrationDatabaseUrl } from './local-database-env'

dotenv.config({ quiet: true })
const connection = resolveMigrationDatabaseUrl()
if (!connection) throw new Error('MIGRATION_DATABASE_URL is required; use the migrator role')
const target = new URL(connection)
if (
  process.argv.slice(2).length > 0 ||
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  !['/contexta', '/contexta_test'].includes(target.pathname) ||
  ['staging', 'production'].includes(process.env.APP_ENV ?? '')
) {
  throw new Error('Word registration upgrade requires the local contexta development/test database')
}

const sql = postgres(connection, { max: 1, prepare: false, onnotice: () => {} })
try {
  const [owner] = await sql`
    select pg_get_userbyid(nspowner) = current_user as permitted
    from pg_namespace where nspname = 'public'`
  if (!owner?.permitted) throw new Error('Use the schema owner/migrator for DDL')
  const before = await sql`select * from drizzle.__drizzle_migrations order by id`
  await sql.unsafe(await readFile('scripts/db/upgrade-word-registration.sql', 'utf8'))
  const after = await sql`select * from drizzle.__drizzle_migrations order by id`
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('Migration ledger changed unexpectedly')
  }
  const summary = await sql`
    select registration_method, count(*)::int as total
    from words group by registration_method order by registration_method`
  console.info(`Word registration upgraded: ${target.hostname}${target.pathname}`)
  console.info(JSON.stringify({ methods: summary, migrationRecords: after.length }))
} finally {
  await sql.end()
}
