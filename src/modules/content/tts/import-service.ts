import { randomUUID } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { ttsImportJobs } from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import {
  getObjectStorageProvider,
  getResourceStorageProvider,
  type ObjectStorageProvider,
} from '@/modules/object-storage'
import { TTS_IMPORT_MAX_ARCHIVE_BYTES } from './import-policy'
import { ensureTtsStorageWritable } from './storage-write-policy'

const prepareImportSchema = z.strictObject({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/\.zip$/iu),
  byteSize: z.number().int().min(1).max(TTS_IMPORT_MAX_ARCHIVE_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
})

function assertWrite(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权导入内容音频', 'INSUFFICIENT_PERMISSION')
  }
}

export type PreparedTtsImportUpload = {
  importJobId: string
  uploadUrl: string
  expiresAt: Date
  headers: Record<string, string>
}

export async function prepareTtsImportUpload(
  rawInput: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<PreparedTtsImportUpload> {
  assertWrite(actor)
  const parsed = prepareImportSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('请选择不超过 64MB 的 ZIP 导入包', 'VALIDATION_FAILED')
  }
  storage ??= await getResourceStorageProvider('content')
  if (storage.adapterKey === 'fake') {
    throw new ContentServiceError('当前环境未配置可直传的对象存储', 'INVALID_STATE')
  }
  await ensureTtsStorageWritable(storage)
  const id = randomUUID()
  const objectKey = `tts/imports/${id}.zip`
  const access = await storage.presignPut({
    bucketRole: 'transfer',
    objectKey,
    mimeType: 'application/zip',
    sha256: parsed.data.sha256,
  })
  await db.insert(ttsImportJobs).values({
    id,
    storageBackend: storage.adapterKey,
    objectKey,
    sha256: parsed.data.sha256,
    byteSize: parsed.data.byteSize,
    requestedByAdminUserId: actor.adminUserId,
    availableAt: new Date('9999-12-31T23:59:59.000Z'),
  })
  return {
    importJobId: id,
    uploadUrl: access.url,
    expiresAt: access.expiresAt,
    headers: {
      'Content-Type': 'application/zip',
      'If-None-Match': '*',
      'x-amz-meta-sha256': parsed.data.sha256,
    },
  }
}

export async function completeTtsImportUpload(
  rawJobId: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<{ importJobId: string }> {
  assertWrite(actor)
  const jobId = z.uuid().safeParse(rawJobId)
  if (!jobId.success) throw new ContentServiceError('导入任务标识格式不正确', 'VALIDATION_FAILED')
  const [job] = await db
    .select()
    .from(ttsImportJobs)
    .where(
      and(
        eq(ttsImportJobs.id, jobId.data),
        eq(ttsImportJobs.requestedByAdminUserId, actor.adminUserId),
      ),
    )
    .limit(1)
  if (!job) throw new ContentServiceError('导入任务不存在', 'NOT_FOUND')
  if (job.uploadCompletedAt) return { importJobId: job.id }
  storage ??= getObjectStorageProvider(job.storageBackend)
  if (job.status !== 'pending' || job.storageBackend !== storage.adapterKey) {
    throw new ContentServiceError('导入任务当前不能登记上传结果', 'INVALID_STATE')
  }
  const metadata = await storage.getMetadata({
    bucketRole: 'transfer',
    objectKey: job.objectKey,
  })
  if (
    metadata.sha256 !== job.sha256 ||
    metadata.byteSize !== job.byteSize ||
    metadata.mimeType !== 'application/zip'
  ) {
    throw new ContentServiceError('上传包的大小、类型或哈希与登记值不一致', 'VALIDATION_FAILED')
  }
  const now = new Date()
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(ttsImportJobs)
      .set({ uploadCompletedAt: now, availableAt: now, updatedAt: now })
      .where(
        and(
          eq(ttsImportJobs.id, job.id),
          eq(ttsImportJobs.status, 'pending'),
          eq(ttsImportJobs.requestedByAdminUserId, actor.adminUserId),
        ),
      )
      .returning({ id: ttsImportJobs.id })
    if (!updated) throw new ContentServiceError('导入任务状态已经变化', 'CONFLICT')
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
  })
  return { importJobId: job.id }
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
}

export async function listRecentTtsImportJobs(
  actor: ContentActor,
  limit = 5,
): Promise<AdminTtsImportJob[]> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容音频导入', 'INSUFFICIENT_PERMISSION')
  }
  return db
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
    })
    .from(ttsImportJobs)
    .orderBy(desc(ttsImportJobs.createdAt))
    .limit(z.number().int().min(1).max(20).parse(limit))
}
