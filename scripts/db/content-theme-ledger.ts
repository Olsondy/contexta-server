import { readMigrationFiles } from 'drizzle-orm/migrator'
import type postgres from 'postgres'
import { captureCatalog } from './content-theme-catalog'
import { fingerprint } from './content-theme-cutover'

/** The theme cutover produces exactly these baselines; later migrations run through `db:migrate`. */
const domainBaselineCount = 7

/** The consolidated baseline is bookkeeping only after the actual final schema is proven. */
export async function synchronizeContentThemeLedger(
  connection: postgres.Sql,
  expectedCatalog: Awaited<ReturnType<typeof captureCatalog>>,
  beforeLedger: Array<{ id: number; hash: string; created_at: string }>,
  options = { schema: 'public', ledgerSchema: 'drizzle' },
) {
  const migrations = readMigrationFiles({ migrationsFolder: 'drizzle' }).slice(
    0,
    domainBaselineCount,
  )
  if (migrations.length !== domainBaselineCount) throw new Error('Expected seven domain baselines')
  if (!/^[a-z_][a-z_0-9]*$/.test(options.ledgerSchema)) throw new Error('Invalid ledger schema')
  const table = `"${options.ledgerSchema}"."__drizzle_migrations"`
  return connection.begin(async (tx) => {
    await tx`set local lock_timeout='10s'`
    await tx.unsafe(`lock table ${table} in access exclusive mode`)
    if (
      fingerprint(await captureCatalog(tx as unknown as postgres.Sql, options.schema)) !==
      fingerprint(expectedCatalog)
    )
      throw new Error('Actual schema differs from verified seven-baseline installation')
    const ledger = await tx.unsafe<typeof beforeLedger>(`select * from ${table} order by id`)
    const aligned =
      ledger.length === migrations.length &&
      ledger.every((row, index) => {
        const expected = migrations[index]
        return (
          expected &&
          row.hash === expected.hash &&
          String(row.created_at) === String(expected.folderMillis)
        )
      })
    if (aligned) return { updated: false }
    if (fingerprint(ledger) !== fingerprint(beforeLedger) || ledger.length !== migrations.length)
      throw new Error('Migration ledger changed since backup')
    for (const [index, row] of ledger.entries()) {
      const migration = migrations[index]
      if (!migration) throw new Error('Missing baseline')
      await tx.unsafe(`update ${table} set hash=$1,created_at=$2 where id=$3`, [
        migration.hash,
        migration.folderMillis,
        row.id,
      ])
    }
    return { updated: true }
  })
}
