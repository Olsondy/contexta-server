import { sql } from 'drizzle-orm'

export const migrationImportLock = 'contexta.content-migration'

export async function tryImportTransactionLock(
  handle: Pick<typeof import('@/db/client').db, 'execute'>,
) {
  const rows = await handle.execute<{ acquired: boolean }>(sql`
    select pg_try_advisory_xact_lock(hashtext(${migrationImportLock})) as acquired
  `)
  return [...rows][0]?.acquired === true
}
