import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from '@/db/schema'
import { migrationImportLock } from '@/modules/content-transfer/import-lock'
import { ContentMigrationError } from './failure'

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
  const client = postgres(url, { max: 1, max_lifetime: null, prepare: false })
  return {
    database: drizzle(client, { schema }),
    close: () => client.end({ timeout: 5 }),
  }
}

export type MigrationImportSession = {
  database: MigrationDatabase
  transaction: <R>(
    write: (tx: MigrationDatabase) => Promise<R>,
    isolation?: 'repeatable read' | 'serializable',
  ) => Promise<R>
}

/** Keep the session lock and every group transaction on the same PostgreSQL connection. */
export async function withMigrationImportSession<T>(
  db: MigrationDatabase,
  run: (session: MigrationImportSession) => Promise<T>,
): Promise<T> {
  const connection = await db.$client.reserve()
  try {
    const [lock] = await connection<Array<{ acquired: boolean }>>`
      select pg_try_advisory_lock(hashtext(${migrationImportLock})) as acquired
    `
    if (!lock?.acquired) throw new ContentMigrationError('目标环境已有导入正在运行')
    try {
      // Drizzle uses the pool's type parsers. postgres-js does not expose options
      // on its reserved client, even though it uses the same parsers internally.
      const database = drizzle(Object.assign(connection, { options: db.$client.options }), {
        schema,
      })
      return await run({
        database,
        async transaction(write, isolation) {
          if (isolation === 'serializable') await connection`begin isolation level serializable`
          else if (isolation === 'repeatable read')
            await connection`begin isolation level repeatable read`
          else await connection`begin`
          try {
            const result = await write(database)
            await connection`commit`
            return result
          } catch (error) {
            await connection`rollback`
            throw error
          }
        },
      })
    } finally {
      await connection`select pg_advisory_unlock(hashtext(${migrationImportLock}))`
    }
  } finally {
    connection.release()
  }
}
