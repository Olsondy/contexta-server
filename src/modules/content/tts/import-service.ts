import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNull, like, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { ttsImportItems, ttsImportJobs } from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  ContentUploadError,
  completeTransferUpload,
  partSize,
  receivedTransferParts,
} from '@/modules/content-transfer/multipart'
import {
  getObjectStorageProvider,
  getResourceStorageProvider,
  type ObjectStorageProvider,
} from '@/modules/object-storage'
import { abortImportTransfer, importTransferStorage } from './import-archive'
import { TTS_IMPORT_ARCHIVE_LIMIT_MESSAGE, TTS_IMPORT_MAX_ARCHIVE_BYTES } from './import-policy'
import { ensureTtsStorageWritable } from './storage-write-policy'

const prepareImportSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(5)
    .max(240)
    .regex(/^[^/\\\p{Cc}]+\.zip$/iu),
  byteSize: z.number().int().min(1).max(TTS_IMPORT_MAX_ARCHIVE_BYTES),
  fingerprint: z.hash('sha256'),
})

export const audioPackageObjectFilter = like(ttsImportJobs.objectKey, 'tts/imports/%')

function assertWrite(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权导入内容音频', 'INSUFFICIENT_PERMISSION')
  }
}

function pendingUpload() {
  return and(
    eq(ttsImportJobs.status, 'pending'),
    isNull(ttsImportJobs.uploadCompletedAt),
    isNull(ttsImportJobs.objectPurgedAt),
  )
}

export type PreparedTtsImportUpload = {
  importJobId: string
  uploaded: number[] | null
}

export async function prepareTtsImportUpload(
  rawInput: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<PreparedTtsImportUpload> {
  assertWrite(actor)
  const parsed = prepareImportSchema.safeParse(rawInput)
  if (!parsed.success)
    throw new ContentServiceError(TTS_IMPORT_ARCHIVE_LIMIT_MESSAGE, 'VALIDATION_FAILED')
  const { byteSize, fingerprint } = parsed.data
  const id = randomUUID()
  const objectKey = `tts/imports/${id}.zip`
  let created: { storage: ObjectStorageProvider; uploadId: string } | undefined
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tts-import:${actor.adminUserId}:${fingerprint}`}, 0))`,
      )
      const [existing] = await tx
        .select()
        .from(ttsImportJobs)
        .where(
          and(
            pendingUpload(),
            audioPackageObjectFilter,
            eq(ttsImportJobs.requestedByAdminUserId, actor.adminUserId),
            eq(ttsImportJobs.uploadFingerprint, fingerprint),
            eq(ttsImportJobs.byteSize, byteSize),
          ),
        )
        .for('update')
      if (existing?.uploadId) {
        const recorded = storageForImport(existing.storageBackend, storage)
        await ensureTtsStorageWritable(recorded)
        const transfer = importTransferStorage(recorded)
        if ((await transfer.size(existing.objectKey)) !== null)
          return { importJobId: existing.id, uploaded: null }
        const parts = await receivedTransferParts(
          transfer,
          { objectKey: existing.objectKey, uploadId: existing.uploadId },
          byteSize,
        )
        await tx
          .update(ttsImportJobs)
          .set({
            receivedBytes: parts.reduce((total, part) => total + part.size, 0),
            updatedAt: new Date(),
          })
          .where(eq(ttsImportJobs.id, existing.id))
        return { importJobId: existing.id, uploaded: parts.map(({ number }) => number) }
      }
      const selected = storage ?? (await getResourceStorageProvider('content', tx))
      await ensureTtsStorageWritable(selected)
      const uploadId = await importTransferStorage(selected).create(objectKey)
      created = { storage: selected, uploadId }
      await tx.insert(ttsImportJobs).values({
        id,
        storageBackend: selected.adapterKey,
        objectKey,
        uploadId,
        uploadFingerprint: fingerprint,
        byteSize,
        requestedByAdminUserId: actor.adminUserId,
        availableAt: new Date('9999-12-31T23:59:59.000Z'),
      })
      return { importJobId: id, uploaded: [] }
    })
  } catch (error) {
    if (created)
      await abortImportTransfer(created.storage, { objectKey, uploadId: created.uploadId })
    throw error
  }
}

function storageForImport(backend: string, injected?: ObjectStorageProvider) {
  const storage = injected ?? getObjectStorageProvider(backend)
  if (storage.adapterKey !== backend)
    throw new ContentServiceError('配音包原先的存储当前不可用。', 'INVALID_STATE')
  return storage
}

async function withImportUpload<T>(
  rawJobId: unknown,
  actor: ContentActor,
  run: (tx: DbTransaction, job: typeof ttsImportJobs.$inferSelect) => Promise<T>,
) {
  assertWrite(actor)
  const jobId = z.uuid().safeParse(rawJobId)
  if (!jobId.success) throw new ContentServiceError('导入任务标识格式不正确', 'VALIDATION_FAILED')
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(ttsImportJobs)
      .where(
        and(
          eq(ttsImportJobs.id, jobId.data),
          eq(ttsImportJobs.requestedByAdminUserId, actor.adminUserId),
          audioPackageObjectFilter,
        ),
      )
      .for('update')
    if (!job) throw new ContentServiceError('导入任务不存在', 'NOT_FOUND')
    if (job.objectPurgedAt || (!job.uploadCompletedAt && job.status !== 'pending'))
      throw new ContentServiceError('上传已结束，请重新选择配音包。', 'INVALID_STATE')
    return run(tx, job)
  })
}

export async function signTtsImportPart(
  rawJobId: unknown,
  rawPart: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
) {
  return withImportUpload(rawJobId, actor, async (tx, job) => {
    const part = z.number().int().positive().safeParse(rawPart)
    if (!part.success || !job.uploadId || job.uploadCompletedAt)
      throw new ContentServiceError('上传分块编号无效或上传已结束。', 'VALIDATION_FAILED')
    const recorded = storageForImport(job.storageBackend, storage)
    const transfer = importTransferStorage(recorded)
    await ensureTtsStorageWritable(recorded)
    const upload = { objectKey: job.objectKey, uploadId: job.uploadId }
    try {
      const size = partSize(job.byteSize, part.data)
      if (part.data % 4 === 2) {
        const parts = await receivedTransferParts(transfer, upload, job.byteSize)
        await tx
          .update(ttsImportJobs)
          .set({
            receivedBytes: parts.reduce((total, part) => total + part.size, 0),
            updatedAt: new Date(),
          })
          .where(eq(ttsImportJobs.id, job.id))
      }
      return transfer.sign(upload, part.data, size)
    } catch (error) {
      if (error instanceof ContentUploadError)
        throw new ContentServiceError(error.message, 'VALIDATION_FAILED')
      throw error
    }
  })
}

export async function completeTtsImportUpload(
  rawJobId: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<{ importJobId: string }> {
  return withImportUpload(rawJobId, actor, async (tx, job) => {
    if (job.uploadCompletedAt) return { importJobId: job.id }
    const recorded = storageForImport(job.storageBackend, storage)
    await ensureTtsStorageWritable(recorded)
    if (job.uploadId) {
      try {
        await completeTransferUpload(
          importTransferStorage(recorded),
          { objectKey: job.objectKey, uploadId: job.uploadId },
          job.byteSize,
        )
      } catch (error) {
        if (error instanceof ContentUploadError)
          throw new ContentServiceError('配音包尚未传完整，请继续上传。', 'VALIDATION_FAILED')
        throw error
      }
    } else {
      // Old pages can still complete a previously signed single PUT.
      const metadata = await recorded.getMetadata({
        bucketRole: 'transfer',
        objectKey: job.objectKey,
      })
      if (
        metadata.sha256 !== job.sha256 ||
        metadata.byteSize !== job.byteSize ||
        metadata.mimeType !== 'application/zip'
      )
        throw new ContentServiceError('上传包的大小、类型或哈希与登记值不一致', 'VALIDATION_FAILED')
    }
    const now = new Date()
    await tx
      .update(ttsImportJobs)
      .set({
        receivedBytes: job.byteSize,
        uploadCompletedAt: now,
        availableAt: now,
        updatedAt: now,
      })
      .where(eq(ttsImportJobs.id, job.id))
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.tts_import_requested',
        targetType: 'tts_import_job',
        targetId: job.id,
        metadata: { byteSize: job.byteSize, sha256: job.sha256 },
      },
      tx,
    )
    return { importJobId: job.id }
  })
}

export type AdminTtsImportJob = {
  jobId: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  itemCount: number
  succeededCount: number
  rejectedCount: number
  failedCount: number
  lastError: string | null
  uploadCompletedAt: Date | null
  createdAt: Date
  byteSize: number
  receivedBytes: number
}

export async function listRecentTtsImportJobs(
  actor: ContentActor,
  limit = 5,
): Promise<AdminTtsImportJob[]> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容音频导入', 'INSUFFICIENT_PERMISSION')
  }
  const jobs = await db
    .select({
      jobId: ttsImportJobs.id,
      status: ttsImportJobs.status,
      itemCount: ttsImportJobs.itemCount,
      succeededCount: ttsImportJobs.succeededCount,
      rejectedCount: ttsImportJobs.rejectedCount,
      failedCount: ttsImportJobs.failedCount,
      lastError: ttsImportJobs.lastError,
      uploadCompletedAt: ttsImportJobs.uploadCompletedAt,
      createdAt: ttsImportJobs.createdAt,
      byteSize: ttsImportJobs.byteSize,
      receivedBytes: ttsImportJobs.receivedBytes,
    })
    .from(ttsImportJobs)
    .where(audioPackageObjectFilter)
    .orderBy(desc(ttsImportJobs.createdAt))
    .limit(z.number().int().min(1).max(20).parse(limit))
  const active = jobs.filter(
    (job) => job.uploadCompletedAt && (job.status === 'running' || job.status === 'pending'),
  )
  if (active.length === 0) return jobs
  const counts = await db
    .select({
      jobId: ttsImportItems.ttsImportJobId,
      succeededCount: sql<number>`count(*) filter (where ${ttsImportItems.outcome} = 'succeeded')::int`,
      rejectedCount: sql<number>`count(*) filter (where ${ttsImportItems.outcome} = 'rejected')::int`,
      failedCount: sql<number>`count(*) filter (where ${ttsImportItems.outcome} = 'failed')::int`,
    })
    .from(ttsImportItems)
    .where(
      inArray(
        ttsImportItems.ttsImportJobId,
        active.map((job) => job.jobId),
      ),
    )
    .groupBy(ttsImportItems.ttsImportJobId)
  const countsByJob = new Map(counts.map((count) => [count.jobId, count]))
  return jobs.map((job) => ({ ...job, ...countsByJob.get(job.jobId) }))
}
