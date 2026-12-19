import postgres from 'postgres'
import { migrateBusinessCalendar } from '@/modules/business-calendar/migration'

import { LOCAL_DATABASE_ENV_FILE, resolveMigrationDatabaseUrl } from '../db/local-database-env'

const args = process.argv.slice(2)
const option = (name: string) => args[args.indexOf(name) + 1]
const envFile = args.includes('--env-file') ? option('--env-file') : LOCAL_DATABASE_ENV_FILE
const url = resolveMigrationDatabaseUrl(envFile)
if (!url) throw new Error('MIGRATION_DATABASE_URL is required')
const source = args.includes('--from') ? option('--from') : undefined
const target = args.includes('--to') ? option('--to') : undefined
if (!target || (args.includes('--apply') && !source))
  throw new Error('A valid --to is required; --apply also requires --from')
const sql = postgres(url, { max: 1, prepare: false })
try {
  const result = await migrateBusinessCalendar(sql, {
    target,
    expectedSource: source ?? target,
    apply: args.includes('--apply'),
  })
  console.info(JSON.stringify(result, null, 2))
} finally {
  await sql.end()
}
