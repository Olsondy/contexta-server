import 'server-only'
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { ServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferPushes,
  contentTransferRuns,
  contentTransferSenderKeys,
  contentTransferTargets,
} from '@/db/schema'
import { appendAuditLog, type DbHandle } from '@/modules/audit/service'
import { type ExportActor, requireExport } from './export-access'
import { importHistoryPath } from './import-contracts'
import { launchTransferProcess } from './launch'
import { ContentPushError } from './push-contracts'
import { requirePushTarget } from './push-settings'
import { activeRunStatuses, interruptStaleRuns, transferRunScope } from './run-lifecycle'

type Environment = ServerEnvironment['APP_ENV']

export function pushRunScope(environment: Environment) {
  return transferRunScope(environment, 'export', 'push')
}

export async function failUnpackedPushes(environment: Environment, tx: DbHandle = db) {
  const failed = await tx
    .update(contentTransferRuns)
    .set({
      status: 'failed',
      completedAt: new Date(),
      failureReason: '打包未完成，请重新创建导出。',
    })
    .where(
      and(
        pushRunScope(environment),
        eq(contentTransferRuns.status, 'pending'),
        sql`exists (
    select 1 from content_transfer_runs pack where pack.package_id = ${contentTransferRuns.packageId}
      and pack.kind = 'pack' and pack.status in ('cancelled', 'failed', 'interrupted')
  )`,
      ),
    )
    .returning({ id: contentTransferRuns.id })
  await failPushDeliveries(tx, failed)
}

async function failPushDeliveries(tx: DbHandle, runs: { id: string }[]) {
  if (!runs.length) return
  await tx
    .update(contentTransferDeliveries)
    .set({ status: 'failed', completedAt: new Date() })
    .where(
      inArray(
        contentTransferDeliveries.id,
        tx
          .select({ id: contentTransferPushes.deliveryId })
          .from(contentTransferPushes)
          .where(
            inArray(
              contentTransferPushes.runId,
              runs.map(({ id }) => id),
            ),
          ),
      ),
    )
}

export async function interruptExpiredPushes(environment: Environment) {
  if (environment !== 'local' && environment !== 'test') return
  await db.transaction(async (tx) => {
    await failUnpackedPushes(environment, tx)
    const packing = sql`exists (select 1 from content_transfer_runs pack
      where pack.package_id = ${contentTransferRuns.packageId} and pack.kind = 'pack'
      and pack.status in ('pending', 'running'))`
    const stale = await interruptStaleRuns(
      and(pushRunScope(environment), sql`not (${packing})`),
      '推送已中断，可以继续传输。',
      tx,
    )
    await failPushDeliveries(tx, stale)
  })
}

export async function enqueueContentPush(
  tx: DbHandle,
  environment: Environment,
  actor: ExportActor,
  packageId: string,
  targetId: string,
) {
  const target = await requirePushTarget(environment, targetId, tx)
  if (!process.env.PROVIDER_SECRET_ENCRYPTION_KEY) throw new ContentPushError('encryption')
  const [sender] = await tx
    .select({ fingerprint: contentTransferSenderKeys.fingerprint })
    .from(contentTransferSenderKeys)
    .where(eq(contentTransferSenderKeys.environment, environment))
  if (!sender) throw new ContentPushError('no_key')
  const runId = randomUUID()
  const deliveryId = randomUUID()
  const [run] = await tx
    .insert(contentTransferRuns)
    .values({ id: runId, packageId, kind: 'push' })
    .onConflictDoNothing()
    .returning({ id: contentTransferRuns.id })
  if (!run) throw new ContentPushError('busy')
  await tx.insert(contentTransferDeliveries).values({
    id: deliveryId,
    packageId,
    method: 'push',
    status: 'running',
    requestedByAdminUserId: actor.adminUserId,
  })
  await tx
    .insert(contentTransferPushes)
    .values({ runId, deliveryId, targetId: target.id, senderFingerprint: sender.fingerprint })
  await appendAuditLog(
    actor,
    {
      action: 'content_transfer.push_requested',
      targetType: 'content_transfer_package',
      targetId: packageId,
      metadata: { deliveryId, targetId: target.id },
    },
    tx,
  )
  return { runId, deliveryId }
}

async function launchPush(runId: string) {
  try {
    await launchTransferProcess('push', runId)
  } catch {
    await finishPush(runId, 'failed', '无法开始推送，请重试。')
  }
}

export async function startContentPush(packageId: string, targetId: string, actor: ExportActor) {
  const environment = requireExport(actor)
  z.uuid().parse(packageId)
  await interruptExpiredPushes(environment)
  const queued = await db.transaction(async (tx) => {
    const [pkg] = await tx
      .select({ id: contentTransferPackages.id })
      .from(contentTransferPackages)
      .innerJoin(contentTransferRuns, eq(contentTransferRuns.packageId, contentTransferPackages.id))
      .where(
        and(
          eq(contentTransferPackages.id, packageId),
          eq(contentTransferPackages.environment, environment),
          eq(contentTransferPackages.direction, 'export'),
          eq(contentTransferRuns.kind, 'pack'),
          eq(contentTransferRuns.status, 'succeeded'),
        ),
      )
    if (!pkg) throw new ContentPushError('package')
    return enqueueContentPush(tx, environment, actor, packageId, targetId)
  })
  await launchPush(queued.runId)
  return queued
}

export async function retryContentPush(packageId: string, deliveryId: string, actor: ExportActor) {
  const environment = requireExport(actor)
  z.uuid().parse(packageId)
  await interruptExpiredPushes(environment)
  z.uuid().parse(deliveryId)
  const runId = await db.transaction(async (tx) => {
    const [entry] = await tx
      .select({
        status: contentTransferRuns.status,
        targetId: contentTransferPushes.targetId,
        fingerprint: contentTransferPushes.senderFingerprint,
      })
      .from(contentTransferPushes)
      .innerJoin(
        contentTransferDeliveries,
        eq(contentTransferDeliveries.id, contentTransferPushes.deliveryId),
      )
      .innerJoin(contentTransferRuns, eq(contentTransferRuns.id, contentTransferPushes.runId))
      .where(
        and(
          pushRunScope(environment),
          eq(contentTransferDeliveries.packageId, packageId),
          eq(contentTransferPushes.deliveryId, deliveryId),
        ),
      )
      .for('update', { of: contentTransferPushes })
    if (!entry) throw new ContentPushError('not_found')
    if (entry.status !== 'failed' && entry.status !== 'interrupted')
      throw new ContentPushError('busy')
    await requirePushTarget(environment, entry.targetId, tx)
    const [sender] = await tx
      .select({ fingerprint: contentTransferSenderKeys.fingerprint })
      .from(contentTransferSenderKeys)
      .where(eq(contentTransferSenderKeys.environment, environment))
    if (sender?.fingerprint !== entry.fingerprint) throw new ContentPushError('key_changed')
    if (!process.env.PROVIDER_SECRET_ENCRYPTION_KEY) throw new ContentPushError('encryption')
    const [run] = await tx
      .insert(contentTransferRuns)
      .values({ packageId, kind: 'push' })
      .onConflictDoNothing()
      .returning({ id: contentTransferRuns.id })
    if (!run) throw new ContentPushError('busy')
    await tx
      .update(contentTransferPushes)
      .set({ runId: run.id })
      .where(eq(contentTransferPushes.deliveryId, deliveryId))
    await tx
      .update(contentTransferDeliveries)
      .set({ status: 'running', completedAt: null })
      .where(eq(contentTransferDeliveries.id, deliveryId))
    return run.id
  })
  await launchPush(runId)
  return { runId }
}

export async function finishPush(
  runId: string,
  status: 'succeeded' | 'failed',
  failureReason?: string,
) {
  await db.transaction(async (tx) => {
    const now = new Date()
    const [updated] = await tx
      .update(contentTransferRuns)
      .set({
        status,
        completedAt: now,
        progress: status === 'succeeded' ? 100 : undefined,
        failureReason: failureReason ?? null,
      })
      .where(
        and(
          eq(contentTransferRuns.id, runId),
          eq(contentTransferRuns.kind, 'push'),
          inArray(contentTransferRuns.status, [...activeRunStatuses]),
        ),
      )
      .returning({ id: contentTransferRuns.id })
    if (!updated) return
    await tx
      .update(contentTransferDeliveries)
      .set({ status, completedAt: now })
      .where(
        inArray(
          contentTransferDeliveries.id,
          tx
            .select({ id: contentTransferPushes.deliveryId })
            .from(contentTransferPushes)
            .where(eq(contentTransferPushes.runId, runId)),
        ),
      )
  })
}

export async function readPushes(packageId: string, actor: ExportActor) {
  const environment = requireExport(actor)
  const rows = await db
    .select({
      id: contentTransferPushes.deliveryId,
      name: contentTransferTargets.name,
      origin: contentTransferTargets.origin,
      remotePackageId: contentTransferPushes.remotePackageId,
      status: contentTransferRuns.status,
      progress: contentTransferRuns.progress,
      targetRemovedAt: contentTransferTargets.removedAt,
      failureReason: contentTransferRuns.failureReason,
      createdAt: contentTransferDeliveries.createdAt,
    })
    .from(contentTransferPushes)
    .innerJoin(
      contentTransferTargets,
      eq(contentTransferTargets.id, contentTransferPushes.targetId),
    )
    .innerJoin(contentTransferRuns, eq(contentTransferRuns.id, contentTransferPushes.runId))
    .innerJoin(
      contentTransferDeliveries,
      eq(contentTransferDeliveries.id, contentTransferPushes.deliveryId),
    )
    .where(and(pushRunScope(environment), eq(contentTransferDeliveries.packageId, packageId)))
    .orderBy(desc(contentTransferDeliveries.createdAt), desc(contentTransferDeliveries.id))
  return rows.map(({ origin, remotePackageId, ...row }) => ({
    ...row,
    previewHref:
      row.status === 'succeeded' && remotePackageId
        ? `${origin}${importHistoryPath}/${remotePackageId}`
        : null,
  }))
}
