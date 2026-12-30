import { and, eq, inArray, isNull, lte, notExists } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferPreviews,
  contentTransferRuns,
  contentTransferUploads,
} from '@/db/schema'
import {
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
} from '@/modules/object-storage'
import { interruptExpiredChecks } from './import-repository'
import { importObjectKey } from './multipart'
import { activeRunStatuses } from './run-lifecycle'

export async function cleanupContentUploads(now: Date, storage?: ObjectStorageProvider) {
  const environment = getServerEnvironment().APP_ENV
  if (environment === 'local') return 0
  await interruptExpiredChecks(environment)
  const expired = and(
    eq(contentTransferPackages.environment, environment),
    eq(contentTransferPackages.direction, 'import'),
    isNull(contentTransferUploads.purgedAt),
    lte(contentTransferUploads.expiresAt, now),
  )
  const rows = await db
    .select({ id: contentTransferUploads.packageId })
    .from(contentTransferUploads)
    .innerJoin(
      contentTransferPackages,
      eq(contentTransferPackages.id, contentTransferUploads.packageId),
    )
    .where(expired)
  let purged = 0
  for (const { id } of rows) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ upload: contentTransferUploads })
        .from(contentTransferUploads)
        .innerJoin(
          contentTransferPackages,
          eq(contentTransferPackages.id, contentTransferUploads.packageId),
        )
        .where(
          and(
            expired,
            eq(contentTransferUploads.packageId, id),
            notExists(
              tx
                .select({ id: contentTransferRuns.id })
                .from(contentTransferRuns)
                .where(
                  and(
                    eq(contentTransferRuns.packageId, id),
                    inArray(contentTransferRuns.status, [...activeRunStatuses]),
                  ),
                ),
            ),
          ),
        )
        .for('update', { of: contentTransferUploads })
      if (!row) return
      const { uploadId, storageBackend } = row.upload
      const transfer = (storage ?? getObjectStorageProvider(storageBackend)).multipartTransfer
      if (!transfer)
        throw new Error('Recorded content upload storage cannot clean up multipart uploads')
      const objectKey = importObjectKey(environment, id)
      if (uploadId) {
        try {
          await transfer.abort({ objectKey, uploadId })
        } catch (error) {
          if (!(error instanceof ObjectStorageError) || error.category !== 'not_found') throw error
        }
      }
      // Completion might have reached S3 before the app persisted receipt.
      await transfer.delete(objectKey)
      await tx
        .update(contentTransferUploads)
        .set({ uploadId: null, purgedAt: now, clips: null })
        .where(eq(contentTransferUploads.packageId, id))
      await tx
        .update(contentTransferDeliveries)
        .set({ status: 'failed', completedAt: now })
        .where(
          and(
            eq(contentTransferDeliveries.packageId, id),
            eq(contentTransferDeliveries.status, 'running'),
          ),
        )
      await tx.delete(contentTransferPreviews).where(eq(contentTransferPreviews.packageId, id))
      purged += 1
    })
  }
  return purged
}
