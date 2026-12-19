import { readFile } from 'node:fs/promises'
import dotenv from 'dotenv'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { initializeBusinessCalendar } from '../src/modules/business-calendar/migration'
import { resolveMigrationDatabaseUrl } from './db/local-database-env'

dotenv.config({ quiet: true })

const migrationDatabaseUrl = resolveMigrationDatabaseUrl()

if (!migrationDatabaseUrl) {
  throw new Error('MIGRATION_DATABASE_URL is required; the runtime application account is not used')
}

const sql = postgres(migrationDatabaseUrl, { max: 1, prepare: false })
const db = drizzle(sql)
const { migrate } = await import('drizzle-orm/postgres-js/migrator')

try {
  const args = process.argv.slice(2)
  if (args.some((arg) => arg.endsWith('audio-backfill')))
    throw new Error('Audio backfill was removed: content failures no longer create audio records')
  if (args.some((arg) => arg !== '--upgrade-speech-presets'))
    throw new Error('Unknown migration option')
  if (args.includes('--upgrade-speech-presets')) {
    const target = new URL(migrationDatabaseUrl)
    if (
      ['staging', 'production'].includes(process.env.APP_ENV ?? '') ||
      /(?:staging|production)/iu.test(target.pathname)
    )
      throw new Error(
        'Speech baseline upgrade is for the prelaunch development database; use a reviewed environment-specific upgrade for deployed databases',
      )
    // Explicit opt-in for databases that already applied 0005; never runs on ordinary migrate.
    await sql.unsafe(await readFile('scripts/db/upgrade-speech-presets.sql', 'utf8'))
    console.info(
      `Speech schema upgraded: ${target.hostname}:${target.port || '5432'}${target.pathname}`,
    )
  }
  await migrate(db, { migrationsFolder: 'drizzle' })
  await initializeBusinessCalendar(sql, 'Asia/Shanghai')
  console.info('Database migrations completed')
} finally {
  await sql.end()
}
