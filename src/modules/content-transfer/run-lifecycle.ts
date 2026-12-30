import 'server-only'
import { and, eq, inArray, lt, type SQL } from 'drizzle-orm'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { contentTransferPackages, contentTransferRuns } from '@/db/schema'

export const activeRunStatuses = ['pending', 'running'] as const

export function transferRunScope(
  environment: ServerEnvironment['APP_ENV'],
  direction: 'export' | 'import',
  kind: 'pack' | 'check' | 'plan' | 'import' | 'push',
) {
  return and(
    eq(contentTransferRuns.kind, kind),
    inArray(
      contentTransferRuns.packageId,
      db
        .select({ id: contentTransferPackages.id })
        .from(contentTransferPackages)
        .where(
          and(
            eq(contentTransferPackages.environment, environment),
            eq(contentTransferPackages.direction, direction),
          ),
        ),
    ),
  )
}

export function staleRunFilter(now = new Date()) {
  return and(
    inArray(contentTransferRuns.status, [...activeRunStatuses]),
    lt(contentTransferRuns.heartbeatAt, new Date(now.getTime() - 60_000)),
  )
}

export function interruptStaleRuns(
  scope: SQL | undefined,
  failureReason: string,
  handle: Pick<typeof db, 'update'> = db,
) {
  const now = new Date()
  return handle
    .update(contentTransferRuns)
    .set({ status: 'interrupted', completedAt: now, failureReason })
    .where(and(scope, staleRunFilter(now)))
    .returning({ packageId: contentTransferRuns.packageId, id: contentTransferRuns.id })
}
