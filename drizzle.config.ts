import dotenv from 'dotenv'
import { defineConfig } from 'drizzle-kit'
import { resolveMigrationDatabaseUrl } from './scripts/db/local-database-env'

dotenv.config({ quiet: true })

const databaseUrl = resolveMigrationDatabaseUrl() ?? process.env.DATABASE_URL

if (!databaseUrl) {
  throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required')
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
})
