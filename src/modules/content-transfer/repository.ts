import 'server-only'
import { rm } from 'node:fs/promises'
import { and, desc, eq, inArray, lt, type SQL, sql } from 'drizzle-orm'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferRuns,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import { exportArtifact } from './artifacts'
import type { ExportRunStatus } from './contracts'

export const exportActiveStatuses = ['pending', 'running'] as const
const heartbeatWindowMs = 60_000

export function exportRunScope(environment: ServerEnvironment['APP_ENV']) {
  return and(
    eq(contentTransferRuns.kind, 'pack'),
    inArray(
      contentTransferRuns.packageId,
      db
        .select({ id: contentTransferPackages.id })
        .from(contentTransferPackages)
        .where(
          and(
            eq(contentTransferPackages.environment, environment),
            eq(contentTransferPackages.direction, 'export'),
          ),
        ),
    ),
  )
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
  } catch (error) {
    logger.error({ err: error }, 'Unable to reconcile content exports at startup')
  }
}

/** Check active task leases at Web startup and before reading export records. */
export async function interruptExpiredExports(environment: ServerEnvironment['APP_ENV']) {
  if (environment !== 'local' && environment !== 'test') return
  const now = new Date()
  const expired = await db
    .update(contentTransferRuns)
    .set({
      status: 'interrupted',
      completedAt: now,
      failureReason: '打包已中断，请重新开始。',
    })
    .where(
      and(
        exportRunScope(environment),
        inArray(contentTransferRuns.status, [...exportActiveStatuses]),
        lt(contentTransferRuns.heartbeatAt, new Date(now.getTime() - heartbeatWindowMs)),
      ),
    )
    .returning({ packageId: contentTransferRuns.packageId })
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
    .where(eq(contentTransferDeliveries.packageId, id))
    .orderBy(desc(contentTransferDeliveries.createdAt), desc(contentTransferDeliveries.id))
}

export async function listExports(
  environment: ServerEnvironment['APP_ENV'],
  filters: { query?: string; status?: ExportRunStatus; page: number },
) {
  const { query, status, page } = filters
  const perPage = 30
  const rows = await exportsQuery(
    environment,
    and(
      status ? eq(contentTransferRuns.status, status) : undefined,
      query
        ? sql`exists (
      select 1 from jsonb_array_elements(${contentTransferPackages.wordbooks}) as book
      where strpos(lower(book->>'name'), lower(${query})) > 0
    )`
        : undefined,
    ),
  )
    .orderBy(desc(contentTransferPackages.createdAt), desc(contentTransferPackages.id))
    .limit(perPage + 1)
    .offset((page - 1) * perPage)
  const records = rows.slice(0, perPage)
  const deliveries = records.length
    ? await db
        .selectDistinctOn([contentTransferDeliveries.packageId], {
          packageId: contentTransferDeliveries.packageId,
          status: contentTransferDeliveries.status,
          createdAt: contentTransferDeliveries.createdAt,
        })
        .from(contentTransferDeliveries)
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
    hasNext: rows.length > perPage,
  }
}
