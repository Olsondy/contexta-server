import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from '@/db/schema'

/**
 * The migration scripts open their own single connection instead of the application's
 * `@/db/client`, so they run without the application's full server environment.
 */
export type MigrationDatabase = PostgresJsDatabase<typeof schema> & {
  $client: ReturnType<typeof postgres>
}
export type MigrationTransaction = Parameters<Parameters<MigrationDatabase['transaction']>[0]>[0]
/** Either a connection or a transaction; read-only helpers accept both. */
export type MigrationHandle = MigrationDatabase | MigrationTransaction

export function openMigrationDatabase(url: string): {
  database: MigrationDatabase
  close(): Promise<void>
} {
  const client = postgres(url, { max: 1, prepare: false })
  return {
    database: drizzle(client, { schema }),
    close: () => client.end({ timeout: 5 }),
  }
}
