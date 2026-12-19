import { asc, sql } from 'drizzle-orm'
import { learningBadgeDefinitions } from '@/db/schema/badge-definitions'
import type { DbHandle, DbTransaction } from '@/modules/audit/service'
import { type BadgeDefinition, defaultBadgeDefinitions } from './badge-definition'

/** Writers never lock accounts; readers use the shared mode inside account transactions. */
export async function lockBadgeConfiguration(tx: DbTransaction, mode: 'read' | 'write') {
  if (mode === 'write') {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('learning-badge-catalog'))`)
  } else {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('learning-badge-catalog'))`)
  }
}
export async function readBadgeCatalog(handle: DbHandle): Promise<BadgeDefinition[]> {
  const rows = await handle
    .select()
    .from(learningBadgeDefinitions)
    .orderBy(asc(learningBadgeDefinitions.createdAt), asc(learningBadgeDefinitions.id))
  const initialIds = new Set(defaultBadgeDefinitions.map((entry) => entry.id))
  return [
    // Builtin conditions always come from code, including legacy compatibility action values.
    // Only display metadata and enabled status may be overridden by database rows.
    ...defaultBadgeDefinitions.map((entry) => {
      const override = rows.find((row) => row.id === entry.id)
      return override
        ? {
            ...entry,
            name: override.name ?? entry.name,
            description: override.description ?? entry.description,
            assetVersion: override.assetVersion ?? entry.assetVersion,
            enabled: override.enabled,
          }
        : { ...entry }
    }),
    ...rows
      .filter((row) => !initialIds.has(row.id))
      .map((row) => {
        if (row.name === null || row.description === null || row.assetVersion === null)
          throw new Error('Incomplete custom badge definition')
        return {
          id: row.id,
          name: row.name,
          description: row.description,
          material: row.material,
          action: row.action,
          threshold: row.threshold,
          assetVersion: row.assetVersion,
          builtin: false,
          enabled: row.enabled,
        }
      }),
  ]
}
