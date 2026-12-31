import { openAsBlob } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { contentTransferPackages, contentTransferPushes } from '@/db/schema'
import { logger } from '@/lib/logger'
import { exportArtifact } from '@/modules/content-transfer/artifacts'
import { uploadMissingTransferParts } from '@/modules/content-transfer/browser-upload'
import { exportPackageFilename } from '@/modules/content-transfer/contracts'
import { transferPartBytes } from '@/modules/content-transfer/import-contracts'
import { requestContentPush } from '@/modules/content-transfer/push-client'
import {
  ContentPushError,
  pushDeliverySchema,
  pushReceiptSchema,
  pushStateSchema,
} from '@/modules/content-transfer/push-contracts'
import { finishPush, pushRunScope } from '@/modules/content-transfer/push-runs'
import { loadPushSigner, requirePushTarget } from '@/modules/content-transfer/push-settings'
import { signedPartUrl } from '@/modules/content-transfer/push-signature'
import { claimTransferRun, TransferStopped } from './run-process'

function readReply<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (!result.success) throw new ContentPushError('unavailable')
  return result.data
}

export async function sendPush(runId: string) {
  const environment = getServerEnvironment().APP_ENV
  if (environment !== 'local' && environment !== 'test') return
  const run = await claimTransferRun(runId, pushRunScope(environment))
  if (!run) return
  try {
    const [source] = await db
      .select({
        size: contentTransferPackages.byteSize,
        sha256: contentTransferPackages.sha256,
        selection: contentTransferPackages.selection,
        deliveryId: contentTransferPushes.deliveryId,
        targetId: contentTransferPushes.targetId,
        senderFingerprint: contentTransferPushes.senderFingerprint,
        remotePackageId: contentTransferPushes.remotePackageId,
      })
      .from(contentTransferPushes)
      .innerJoin(contentTransferPackages, eq(contentTransferPackages.id, run.packageId))
      .where(eq(contentTransferPushes.runId, runId))
    if (!source) throw new ContentPushError('package')
    const artifact = exportArtifact(environment, run.packageId)
    const document = pushDeliverySchema.safeParse({
      filename: exportPackageFilename(run.packageId, source.selection.name),
      size: source.size,
      sha256: source.sha256,
      sourceId: source.deliveryId,
    })
    if (!document.success) throw new ContentPushError('package')
    const file = await openAsBlob(artifact.archive).catch(() => null)
    if (!file || file.size !== document.data.size) throw new ContentPushError('package')
    const target = await requirePushTarget(environment, source.targetId)
    const signer = await loadPushSigner(environment)
    if (signer.fingerprint !== source.senderFingerprint) throw new ContentPushError('key_changed')
    const request = (method: 'GET' | 'POST', endpoint: string, body?: unknown) =>
      requestContentPush(target.origin, signer, method, endpoint, body)
    const remotePackageId =
      source.remotePackageId ??
      readReply(pushReceiptSchema, await request('POST', '/deliveries', document.data)).packageId
    const [bound] = await db
      .update(contentTransferPushes)
      .set({ remotePackageId })
      .where(
        and(
          eq(contentTransferPushes.runId, runId),
          eq(contentTransferPushes.deliveryId, source.deliveryId),
        ),
      )
      .returning({ id: contentTransferPushes.deliveryId })
    if (!bound) throw new TransferStopped()
    const endpoint = `/deliveries/${remotePackageId}`
    const state = () => request('GET', endpoint).then((value) => readReply(pushStateSchema, value))
    let current = await state()
    if (current.status === 'uploading' && current.uploaded !== null) {
      if (
        !current.uploaded ||
        current.uploaded.some((part) => part > Math.ceil(file.size / transferPartBytes))
      )
        throw new ContentPushError('unavailable')
      await uploadMissingTransferParts(
        file,
        [...new Set(current.uploaded)],
        async (part) => {
          const response = readReply(
            z.object({ url: z.string() }),
            await request('POST', `${endpoint}/part`, { part }),
          )
          return signedPartUrl(response.url, environment === 'test')
        },
        (sent) => run.setProgress(10 + Math.floor((80 * sent) / file.size)),
        undefined,
        120_000,
      )
    }
    run.setProgress(90)
    if (current.status === 'uploading') await request('POST', `${endpoint}/complete`)
    const deadline = Date.now() + 30 * 60_000
    while (current.status !== 'ready') {
      if (current.status === 'failed') throw new ContentPushError(current.reason ?? 'check_failed')
      if (current.status === 'interrupted') throw new ContentPushError('interrupted')
      if (Date.now() >= deadline) throw new ContentPushError('check_timeout')
      if (current.status === 'received') await request('POST', `${endpoint}/complete`)
      await delay(2_000)
      run.setProgress(95)
      current = await state()
    }
    await finishPush(runId, 'succeeded')
  } catch (error) {
    if (error instanceof TransferStopped) return
    const failure = error instanceof ContentPushError ? error : new ContentPushError('unavailable')
    logger.warn({ runId, code: failure.code }, 'Content transfer push failed')
    await finishPush(runId, 'failed', failure.message)
  } finally {
    await run.close()
  }
}
