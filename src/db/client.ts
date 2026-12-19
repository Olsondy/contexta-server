import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { getServerEnvironment } from '@/config/env'
import * as schema from '@/db/schema'

const globalForDatabase = globalThis as unknown as {
  contextaSql?: ReturnType<typeof postgres>
}

function createSqlClient() {
  const env = getServerEnvironment()

  return postgres(env.DATABASE_URL, {
    max: env.DATABASE_MAX_CONNECTIONS,
    prepare: false,
  })
}

export const sql = globalForDatabase.contextaSql ?? createSqlClient()

if (process.env.NODE_ENV !== 'production') {
  globalForDatabase.contextaSql = sql
}

export const db = drizzle(sql, { schema })
