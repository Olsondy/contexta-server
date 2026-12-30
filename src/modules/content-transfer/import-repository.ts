import 'server-only'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { and, desc, eq, isNull, type SQL, sql } from 'drizzle-orm'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  contentTransferPackages,
  contentTransferRuns,
  contentTransferUploads,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import type { UploadStatus } from './import-contracts'
import { interruptStaleRuns, transferRunScope } from './run-lifecycle'

export function importScope(environment: ServerEnvironment['APP_ENV']) {
  return and(
    eq(contentTransferPackages.environment, environment),
    eq(contentTransferPackages.direction, 'import'),
  )
}

export function checkRunScope(environment: ServerEnvironment['APP_ENV']) {
  return transferRunScope(environment, 'import', 'check')
}

export function importScratch(environment: ServerEnvironment['APP_ENV'], runId: string) {
  return resolve(
    environment === 'staging' || environment === 'production'
      ? '/migration-output'
      : '.local/content-migration',
    'checks',
    environment,
    runId,
  )
}

export async function discardCheckScratch(
  environment: ServerEnvironment['APP_ENV'],
  runId: string,
) {
  try {
    await rm(importScratch(environment, runId), { recursive: true, force: true })
  } catch (error) {
    logger.error({ err: error, runId }, 'Unable to clean content transfer scratch directory')
  }
}

export async function interruptExpiredChecks(environment: ServerEnvironment['APP_ENV']) {
  if (environment === 'local') return
  for (const run of await interruptStaleRuns(
    checkRunScope(environment),
    '检查已中断，请重新检查。',
  ))
    await discardCheckScratch(environment, run.id)
}

const status = sql<UploadStatus>`case
  when ${contentTransferUploads.purgedAt} is not null or ${contentTransferUploads.expiresAt} <= now() then 'expired'
  when ${contentTransferUploads.receivedAt} is null then 'uploading'
  when latest.status in ('pending', 'running') then 'checking'
  when latest.status = 'succeeded' then 'ready'
  when latest.status = 'failed' then 'failed'
  when latest.status = 'interrupted' then 'interrupted'
  else 'received'
end`

export function importRecords(environment: ServerEnvironment['APP_ENV'], filter?: SQL) {
  const latest = db
    .select({
      status: contentTransferRuns.status,
      failureReason: contentTransferRuns.failureReason,
      progress: contentTransferRuns.progress,
    })
    .from(contentTransferRuns)
    .where(
      and(
        eq(contentTransferRuns.packageId, contentTransferPackages.id),
        eq(contentTransferRuns.kind, 'check'),
      ),
    )
    .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
    .limit(1)
    .as('latest')
  return db
    .select({
      id: contentTransferPackages.id,
      filename: contentTransferUploads.filename,
      size: sql<number>`coalesce(${contentTransferPackages.byteSize}, ${contentTransferUploads.expectedBytes})`.mapWith(
        Number,
      ),
      byteSize: contentTransferPackages.byteSize,
      createdAt: contentTransferPackages.createdAt,
      receivedAt: contentTransferUploads.receivedAt,
      expiresAt: contentTransferUploads.expiresAt,
      actorName: adminUsers.name,
      sourceEnvironment: contentTransferUploads.sourceEnvironment,
      exportedAt: contentTransferUploads.exportedAt,
      wordbooks: contentTransferPackages.wordbooks,
      sha256: contentTransferPackages.sha256,
      status: status.as('display_status'),
      progress: latest.progress,
      failureReason: latest.failureReason,
    })
    .from(contentTransferPackages)
    .innerJoin(
      contentTransferUploads,
      eq(contentTransferUploads.packageId, contentTransferPackages.id),
    )
    .innerJoin(adminUsers, eq(adminUsers.id, contentTransferPackages.requestedByAdminUserId))
    .leftJoinLateral(latest, sql`true`)
    .where(and(importScope(environment), filter))
}

export function uploadStatusFilter(value: UploadStatus | undefined) {
  return value ? sql`${status} = ${value}` : undefined
}

export async function countPendingImports(environment: ServerEnvironment['APP_ENV']) {
  await interruptExpiredChecks(environment)
  const records = importRecords(environment).as('records')
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(records)
    .where(sql`${records.status} in ('uploading', 'received', 'ready', 'failed', 'interrupted')`)
  return row?.count ?? 0
}

export function activeImportFilter() {
  return and(
    isNull(contentTransferUploads.purgedAt),
    sql`${contentTransferUploads.expiresAt} > now()`,
  )
}
