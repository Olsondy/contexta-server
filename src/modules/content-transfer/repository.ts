import 'server-only'
import { rm } from 'node:fs/promises'
import { and, count, desc, eq, inArray, type SQL, sql } from 'drizzle-orm'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferPushes,
  contentTransferRuns,
  contentTransferTargets,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import { exportArtifact } from './artifacts'
import type { ExportRunStatus } from './contracts'

import { interruptExpiredPushes } from './push-runs'
import { activeRunStatuses, interruptStaleRuns, transferRunScope } from './run-lifecycle'

export const exportActiveStatuses = activeRunStatuses

export function exportRunScope(environment: ServerEnvironment['APP_ENV']) {
  return transferRunScope(environment, 'export', 'pack')
}

export async function discardIncompleteExport(
  environment: ServerEnvironment['APP_ENV'],
  packageId: string,
) {
  try {
    await rm(exportArtifact(environment, packageId).directory, { recursive: true, force: true })
  } catch (error) {
    logger.error({ err: error, packageId }, 'Unable to remove incomplete content export')
  }
}

/**
 * Downloads stream from the Web process, so none can still be running when it starts. A failure
 * here only affects the export pages and must not keep Web from starting.
 */
export async function reconcileExportsAtStartup(environment: ServerEnvironment['APP_ENV']) {
  try {
    await db
      .update(contentTransferDeliveries)
      .set({ status: 'failed', completedAt: new Date() })
      .where(
        and(
          eq(contentTransferDeliveries.method, 'download'),
          eq(contentTransferDeliveries.status, 'running'),
          inArray(
            contentTransferDeliveries.packageId,
            db
              .select({ id: contentTransferPackages.id })
              .from(contentTransferPackages)
              .where(eq(contentTransferPackages.environment, environment)),
          ),
        ),
      )
    await interruptExpiredExports(environment)
    await interruptExpiredPushes(environment)
  } catch (error) {
    logger.error({ err: error }, 'Unable to reconcile content exports at startup')
  }
}

/** Check active task leases at Web startup and before reading export records. */
export async function interruptExpiredExports(environment: ServerEnvironment['APP_ENV']) {
  if (environment !== 'local' && environment !== 'test') return
  const expired = await interruptStaleRuns(exportRunScope(environment), '打包已中断，请重新开始。')
  for (const { packageId } of expired) await discardIncompleteExport(environment, packageId)
}

export async function failExportLaunch(environment: ServerEnvironment['APP_ENV'], runId: string) {
  await db
    .update(contentTransferRuns)
    .set({
      status: 'failed',
      failureReason: '无法开始打包，请重试。',
      completedAt: new Date(),
    })
    .where(
      and(
        exportRunScope(environment),
        eq(contentTransferRuns.id, runId),
        eq(contentTransferRuns.status, 'pending'),
      ),
    )
}

const resultFields = {
  id: contentTransferPackages.id,
  wordbooks: contentTransferPackages.wordbooks,
  selection: contentTransferPackages.selection,
  createdAt: contentTransferPackages.createdAt,
  byteSize: contentTransferPackages.byteSize,
  summary: contentTransferPackages.summary,
  actorName: adminUsers.name,
  status: contentTransferRuns.status,
  progress: contentTransferRuns.progress,
  failureReason: contentTransferRuns.failureReason,
  completedAt: contentTransferRuns.completedAt,
}

function exportsQuery(environment: ServerEnvironment['APP_ENV'], filter?: SQL) {
  return db
    .select(resultFields)
    .from(contentTransferPackages)
    .innerJoin(
      contentTransferRuns,
      and(
        eq(contentTransferRuns.packageId, contentTransferPackages.id),
        eq(contentTransferRuns.kind, 'pack'),
      ),
    )
    .innerJoin(adminUsers, eq(adminUsers.id, contentTransferPackages.requestedByAdminUserId))
    .where(
      and(
        eq(contentTransferPackages.environment, environment),
        eq(contentTransferPackages.direction, 'export'),
        filter,
      ),
    )
}

export async function findExport(environment: ServerEnvironment['APP_ENV'], id: string) {
  const [record] = await exportsQuery(environment, eq(contentTransferPackages.id, id)).limit(1)
  return record ?? null
}

export async function exportDeliveryHistory(id: string) {
  return db
    .select({
      id: contentTransferDeliveries.id,
      method: contentTransferDeliveries.method,
      status: contentTransferDeliveries.status,
      createdAt: contentTransferDeliveries.createdAt,
      actorName: adminUsers.name,
    })
    .from(contentTransferDeliveries)
    .innerJoin(adminUsers, eq(adminUsers.id, contentTransferDeliveries.requestedByAdminUserId))
    .where(
      and(
        eq(contentTransferDeliveries.packageId, id),
        eq(contentTransferDeliveries.method, 'download'),
      ),
    )
    .orderBy(desc(contentTransferDeliveries.createdAt), desc(contentTransferDeliveries.id))
}

export async function listExports(
  environment: ServerEnvironment['APP_ENV'],
  filters: { query?: string; status?: ExportRunStatus; page: number },
) {
  const { query, status } = filters
  const pageSize = 30
  const matching = () =>
    exportsQuery(
      environment,
      and(
        status ? eq(contentTransferRuns.status, status) : undefined,
        query
          ? sql`(strpos(lower(${contentTransferPackages.selection}->>'name'), lower(${query})) > 0
      or exists (select 1 from jsonb_array_elements(${contentTransferPackages.wordbooks}) as book
        where strpos(lower(book->>'name'), lower(${query})) > 0))`
          : undefined,
      ),
    )
  const [counted] = await db.select({ total: count() }).from(matching().as('records'))
  const total = counted?.total ?? 0
  const page = Math.min(filters.page, Math.max(Math.ceil(total / pageSize), 1))
  const records = await matching()
    .orderBy(desc(contentTransferPackages.createdAt), desc(contentTransferPackages.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  const deliveries = records.length
    ? await db
        .selectDistinctOn([contentTransferDeliveries.packageId], {
          packageId: contentTransferDeliveries.packageId,
          status: contentTransferDeliveries.status,
          method: contentTransferDeliveries.method,
          target: contentTransferTargets.name,
          createdAt: contentTransferDeliveries.createdAt,
        })
        .from(contentTransferDeliveries)
        .leftJoin(
          contentTransferPushes,
          eq(contentTransferPushes.deliveryId, contentTransferDeliveries.id),
        )
        .leftJoin(
          contentTransferTargets,
          eq(contentTransferTargets.id, contentTransferPushes.targetId),
        )
        .where(
          inArray(
            contentTransferDeliveries.packageId,
            records.map((record) => record.id),
          ),
        )
        .orderBy(
          contentTransferDeliveries.packageId,
          desc(contentTransferDeliveries.createdAt),
          desc(contentTransferDeliveries.id),
        )
    : []
  const latestDelivery = new Map(deliveries.map((delivery) => [delivery.packageId, delivery]))
  return {
    records: records.map((record) => ({ ...record, delivery: latestDelivery.get(record.id) })),
    total,
    page,
    pageSize,
  }
}
