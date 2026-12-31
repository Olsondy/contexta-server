import 'server-only'
import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferRuns,
} from '@/db/schema'
import { logger } from '@/lib/logger'
import { appendAuditLog } from '@/modules/audit/service'
import { exportArtifact } from './artifacts'
import {
  type ExportRunStatus,
  exportLimitIssue,
  exportPackageFilename,
  exportSelectionSchema,
} from './contracts'
import { estimateExport, exportBookOptions } from './estimate'
import { type ExportActor, requireExport } from './export-access'
import { launchTransferProcess } from './launch'
import {
  enqueueContentPush,
  failUnpackedPushes,
  interruptExpiredPushes,
  readPushes,
} from './push-runs'
import {
  exportActiveStatuses,
  exportDeliveryHistory,
  exportRunScope,
  failExportLaunch,
  findExport,
  interruptExpiredExports,
  listExports,
} from './repository'

export { ExportAccessDenied } from './export-access'

export async function getExportBookOptions(actor: ExportActor) {
  requireExport(actor)
  return exportBookOptions()
}

export async function getExportEstimate(input: unknown, actor: ExportActor) {
  requireExport(actor)
  return estimateExport(exportSelectionSchema.parse(input))
}

export async function startContentExport(
  input: unknown,
  actor: ExportActor,
  targetId?: string,
): Promise<{ error: string } | { packageId: string }> {
  const environment = requireExport(actor)
  const selection = exportSelectionSchema.parse(input)
  selection.wordbookIds = [...new Set(selection.wordbookIds)]
  selection.statuses = [...new Set(selection.statuses)]
  selection.audioSlots = [...new Set(selection.audioSlots)]
  const estimate = await estimateExport(selection)
  if (estimate.wordCount === 0) return { error: '没有符合所选审核状态的词条。' } as const
  const limitIssue = exportLimitIssue(estimate.indexBytes)
  if (limitIssue) return { error: limitIssue } as const
  const packageId = randomUUID()
  const runId = randomUUID()
  await db.transaction(async (tx) => {
    await tx.insert(contentTransferPackages).values({
      id: packageId,
      environment,
      direction: 'export',
      selection,
      wordbooks: estimate.books,
      requestedByAdminUserId: actor.adminUserId,
    })
    await tx.insert(contentTransferRuns).values({ id: runId, packageId, kind: 'pack' })
    if (targetId) await enqueueContentPush(tx, environment, actor, packageId, targetId)
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.export_started',
        targetType: 'content_transfer_package',
        targetId: packageId,
        metadata: { runId, wordbookIds: selection.wordbookIds },
      },
      tx,
    )
  })
  try {
    await launchTransferProcess('export', runId)
  } catch {
    await failExportLaunch(environment, runId)
    await interruptExpiredPushes(environment)
  }
  return { packageId } as const
}

export async function readContentExports(
  filters: { query?: string; status?: ExportRunStatus; page: number },
  actor: ExportActor,
) {
  const environment = requireExport(actor)
  await interruptExpiredExports(environment)
  await interruptExpiredPushes(environment)
  return listExports(environment, filters)
}

export async function readContentExport(id: string, actor: ExportActor) {
  const environment = requireExport(actor)
  if (!z.uuid().safeParse(id).success) return null
  await interruptExpiredExports(environment)
  await interruptExpiredPushes(environment)
  const record = await findExport(environment, id)
  if (!record) return null
  return {
    ...record,
    filename: exportPackageFilename(record.id, record.selection.name),
    deliveries: await exportDeliveryHistory(id),
    pushes: await readPushes(id, actor),
  }
}

export async function cancelContentExport(id: string, actor: ExportActor) {
  const environment = requireExport(actor)
  const parsed = z.uuid().safeParse(id)
  if (!parsed.success) return false
  return db.transaction(async (tx) => {
    const [changed] = await tx
      .update(contentTransferRuns)
      .set({ status: 'cancelled', completedAt: new Date() })
      .where(
        and(
          exportRunScope(environment),
          eq(contentTransferRuns.packageId, parsed.data),
          inArray(contentTransferRuns.status, [...exportActiveStatuses]),
        ),
      )
      .returning({ id: contentTransferRuns.id })
    if (!changed) return false
    await failUnpackedPushes(environment, tx)
    await appendAuditLog(
      actor,
      {
        action: 'content_transfer.export_cancelled',
        targetType: 'content_transfer_package',
        targetId: parsed.data,
      },
      tx,
    )
    return true
  })
}

export async function openContentExportDownload(id: string, actor: ExportActor) {
  const environment = requireExport(actor)
  if (!z.uuid().safeParse(id).success) return null
  const record = await findExport(environment, id)
  if (record?.status !== 'succeeded' || record.byteSize === null) return null
  const artifact = exportArtifact(environment, record.id)
  const file = await open(artifact.archive, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!file) return null
  let reader: ReadableStreamDefaultReader<Uint8Array>
  const deliveryId = randomUUID()
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== record.byteSize) {
      await file.close()
      return null
    }
    await db.transaction(async (tx) => {
      await tx.insert(contentTransferDeliveries).values({
        id: deliveryId,
        packageId: record.id,
        method: 'download',
        status: 'running',
        requestedByAdminUserId: actor.adminUserId,
      })
      await appendAuditLog(
        actor,
        {
          action: 'content_transfer.download_started',
          targetType: 'content_transfer_package',
          targetId: record.id,
          metadata: { deliveryId },
        },
        tx,
      )
    })
    reader = (Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>).getReader()
  } catch (error) {
    await file.close()
    throw error
  }
  let finalized = false
  const finish = async (status: 'succeeded' | 'failed') => {
    if (finalized) return
    finalized = true
    try {
      await db
        .update(contentTransferDeliveries)
        .set({ status, completedAt: new Date() })
        .where(eq(contentTransferDeliveries.id, deliveryId))
    } catch (error) {
      logger.error({ err: error, deliveryId }, 'Unable to record content export download result')
    }
  }
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          await finish('succeeded')
          controller.close()
        } else controller.enqueue(chunk.value)
      } catch (error) {
        logger.error({ err: error, deliveryId }, 'Content export download failed')
        await finish('failed')
        controller.error(error)
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      } finally {
        await finish('failed')
      }
    },
  })
  const filename = exportPackageFilename(record.id, record.selection.name)
  return { filename, byteSize: record.byteSize, stream }
}
