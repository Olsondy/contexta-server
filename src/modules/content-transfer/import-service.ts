import 'server-only'
import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminUsers,
  audioAssets,
  contentTransferDeliveries,
  contentTransferPackages,
  contentTransferPreviews,
  contentTransferRuns,
  contentTransferUploads,
} from '@/db/schema'
import { appendAuditLog } from '@/modules/audit/service'
import type { AdminRole } from '@/modules/auth/roles'
import { getObjectStorageProvider, getResourceStorageProvider } from '@/modules/object-storage'
import { contentTransferAccess } from './access'
import { newUploadSchema, transferRetentionMs, type UploadStatus } from './import-contracts'
import {
  activeImportFilter,
  checkRunScope,
  countPendingImports,
  importRecords,
  importScope,
  reconcileInboundRuns,
  uploadStatusFilter,
} from './import-repository'
import { hasUnimportedBooks, latestImportRun } from './import-run-repository'
import { launchTransferProcess } from './launch'
import {
  ContentUploadError,
  completeTransferUpload,
  importObjectKey,
  partSize,
  receivedTransferParts,
} from './multipart'
import { ContentPushError, pushDeliverySchema, pushHashMismatchReason } from './push-contracts'
import { lockPushOwner, type PushOwner } from './push-receiver'

export type ImportActor = { adminUserId: string; role: AdminRole }

export class ImportAccessDenied extends Error {}

export function requireImport(actor: ImportActor) {
  const environment = getServerEnvironment().APP_ENV
  if (!contentTransferAccess(environment, actor.role).canImport) throw new ImportAccessDenied()
  return environment
}

export async function startContentUpload(input: unknown, actor: ImportActor) {
  requireImport(actor)
  return registerUpload(newUploadSchema.parse(input), actor)
}

export async function startPushedUpload(input: unknown, actor: ImportActor, owner: PushOwner) {
  requireImport(actor)
  const push = pushDeliverySchema.parse(input)
  return registerUpload({ ...push, fingerprint: push.sha256 }, actor, {
    ...owner,
    sourceId: push.sourceId,
    sha256: push.sha256,
  })
}

async function registerUpload(
  file: z.infer<typeof newUploadSchema>,
  actor: ImportActor,
  push?: { keyId: string; sourceId: string; sha256: string },
) {
  const environment = requireImport(actor)
  const storage = await getResourceStorageProvider('content', db)
  const multipart = storage.multipartTransfer
  if (!multipart) throw new ContentUploadError('当前内容存储不支持分块上传。')
  const packageId = randomUUID()
  const objectKey = importObjectKey(environment, packageId)
  let uploadId: string | undefined
  try {
    return await db.transaction(async (tx) => {
      const registered = push ? await lockPushOwner(tx, push.keyId) : null
      if (push) {
        const [existing] = await tx
          .select({
            id: contentTransferUploads.packageId,
            size: contentTransferUploads.expectedBytes,
            hash: contentTransferUploads.fingerprint,
            purgedAt: contentTransferUploads.purgedAt,
            expiresAt: contentTransferUploads.expiresAt,
            filename: contentTransferUploads.filename,
          })
          .from(contentTransferUploads)
          .innerJoin(
            contentTransferPackages,
            eq(contentTransferPackages.id, contentTransferUploads.packageId),
          )
          .where(
            and(
              importScope(environment),
              eq(contentTransferUploads.pushKeyId, push.keyId),
              eq(contentTransferUploads.pushSourceId, push.sourceId),
            ),
          )
        if (existing) {
          if (existing.purgedAt || existing.expiresAt <= new Date())
            throw new ContentPushError('not_found')
          if (
            existing.size !== file.size ||
            existing.hash !== file.fingerprint ||
            existing.filename !== file.filename
          )
            throw new ContentPushError('invalid')
          return { packageId: existing.id }
        }
      }
      uploadId = await multipart.create(objectKey)
      await tx.insert(contentTransferPackages).values({
        id: packageId,
        environment,
        direction: 'import',
        requestedByAdminUserId: actor.adminUserId,
        selection: { wordbookIds: [], statuses: [], audioSlots: [] },
        wordbooks: [],
        sha256: push?.sha256,
      })
      await tx.insert(contentTransferUploads).values({
        packageId,
        filename: file.filename,
        expectedBytes: file.size,
        fingerprint: file.fingerprint,
        uploadId,
        storageBackend: storage.adapterKey,
        expiresAt: new Date(Date.now() + transferRetentionMs),
        pushKeyId: push?.keyId,
        pushSourceId: push?.sourceId,
        pushKeyName: registered?.key.name,
        sourceEnvironment: push ? 'local' : undefined,
      })
      await tx.insert(contentTransferDeliveries).values({
        packageId,
        method: push ? 'push' : 'upload',
        status: 'running',
        requestedByAdminUserId: actor.adminUserId,
      })
      return { packageId }
    })
  } catch (error) {
    if (uploadId) await multipart.abort({ objectKey, uploadId })
    throw error
  }
}

export function withUpload<T>(
  id: string,
  actor: ImportActor,
  use: (input: {
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
    upload: typeof contentTransferUploads.$inferSelect
    environment: ReturnType<typeof requireImport>
    packageId: string
  }) => Promise<T>,
  owner?: PushOwner | null,
) {
  const environment = requireImport(actor)
  const packageId = z.uuid().parse(id)
  return db.transaction(async (tx) => {
    if (owner) await lockPushOwner(tx, owner.keyId)
    const [upload] = await tx
      .select({ upload: contentTransferUploads })
      .from(contentTransferUploads)
      .innerJoin(
        contentTransferPackages,
        eq(contentTransferPackages.id, contentTransferUploads.packageId),
      )
      .where(
        and(
          importScope(environment),
          activeImportFilter(),
          eq(contentTransferUploads.packageId, packageId),
          owner
            ? eq(contentTransferUploads.pushKeyId, owner.keyId)
            : owner === null
              ? isNull(contentTransferUploads.pushKeyId)
              : undefined,
        ),
      )
      .for('update', { of: contentTransferUploads })
    if (!upload && owner) throw new ContentPushError('not_found')
    if (!upload) throw new ContentUploadError('找不到此内容包，或保留期已结束。')
    return use({ tx, upload: upload.upload, environment, packageId })
  })
}

function uploadStorage(backend: string) {
  const multipart = getObjectStorageProvider(backend).multipartTransfer
  if (!multipart) throw new ContentUploadError('当前内容存储不支持分块上传。')
  return multipart
}

export async function resumeContentUpload(id: string, input: unknown, actor: ImportActor) {
  requireImport(actor)
  const { size, fingerprint } = newUploadSchema.pick({ size: true, fingerprint: true }).parse(input)
  return withUpload(
    id,
    actor,
    async ({ upload, environment, packageId }) => {
      if (size !== upload.expectedBytes || fingerprint !== upload.fingerprint)
        throw new ContentUploadError('请选择上次上传的同一个内容包。')
      return uploadProgress(upload, environment, packageId)
    },
    null,
  )
}

async function uploadProgress(
  upload: typeof contentTransferUploads.$inferSelect,
  environment: ReturnType<typeof requireImport>,
  packageId: string,
) {
  if (upload.receivedAt) return { received: true as const }
  if (!upload.uploadId) throw new ContentUploadError('此上传已经结束，请重新选择内容包。')
  const storage = uploadStorage(upload.storageBackend)
  const objectKey = importObjectKey(environment, packageId)
  if ((await storage.size(objectKey)) !== null) return { received: false as const, uploaded: null }
  const parts = await receivedTransferParts(
    storage,
    { objectKey, uploadId: upload.uploadId },
    upload.expectedBytes,
  )
  return { received: false as const, uploaded: parts.map((part) => part.number) }
}

export async function getPushedUpload(id: string, actor: ImportActor, owner: PushOwner) {
  const environment = requireImport(actor)
  await reconcileInboundRuns(environment)
  return withUpload(
    id,
    actor,
    async ({ tx, upload, packageId }) => {
      const progress = await uploadProgress(upload, environment, packageId)
      if (!progress.received) return { status: 'uploading', uploaded: progress.uploaded } as const
      const [check] = await tx
        .select({
          status: contentTransferRuns.status,
          reason: contentTransferRuns.failureReason,
        })
        .from(contentTransferRuns)
        .where(
          and(eq(contentTransferRuns.packageId, packageId), eq(contentTransferRuns.kind, 'check')),
        )
        .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
        .limit(1)
      if (!check) return { status: 'received' } as const
      if (check.status === 'succeeded') return { status: 'ready' } as const
      if (check.status === 'failed')
        return {
          status: 'failed',
          reason: check.reason === pushHashMismatchReason ? 'hash_mismatch' : 'check_failed',
        } as const
      if (check.status === 'interrupted') return { status: 'interrupted' } as const
      return { status: 'checking' } as const
    },
    owner,
  )
}

export function signContentUploadPart(
  id: string,
  part: number,
  actor: ImportActor,
  owner: PushOwner | null = null,
) {
  return withUpload(
    id,
    actor,
    async ({ upload, environment, packageId }) => {
      if (!upload.uploadId || upload.receivedAt) throw new ContentUploadError('内容包已接收。')
      const storage = uploadStorage(upload.storageBackend)
      const objectKey = importObjectKey(environment, packageId)
      return storage.sign(
        { objectKey, uploadId: upload.uploadId },
        part,
        partSize(upload.expectedBytes, part),
      )
    },
    owner,
  )
}

export async function finishContentUpload(
  id: string,
  actor: ImportActor,
  owner: PushOwner | null = null,
) {
  await withUpload(
    id,
    actor,
    async ({ tx, upload, environment, packageId }) => {
      if (upload.receivedAt) return
      if (!upload.uploadId) throw new ContentUploadError('找不到此上传。')
      const multipart = uploadStorage(upload.storageBackend)
      const objectKey = importObjectKey(environment, packageId)
      const byteSize = await completeTransferUpload(
        multipart,
        { objectKey, uploadId: upload.uploadId },
        upload.expectedBytes,
      )
      const now = new Date()
      await tx
        .update(contentTransferPackages)
        .set({ byteSize })
        .where(eq(contentTransferPackages.id, packageId))
      await tx
        .update(contentTransferUploads)
        .set({
          receivedAt: now,
          expiresAt: new Date(now.getTime() + transferRetentionMs),
          uploadId: null,
        })
        .where(eq(contentTransferUploads.packageId, packageId))
      await tx
        .update(contentTransferDeliveries)
        .set({ status: 'succeeded', completedAt: now })
        .where(
          and(
            eq(contentTransferDeliveries.packageId, packageId),
            eq(contentTransferDeliveries.method, owner ? 'push' : 'upload'),
          ),
        )
      await appendAuditLog(
        actor,
        {
          action: 'content_transfer.upload_received',
          targetType: 'content_transfer_package',
          targetId: packageId,
          metadata: { byteSize },
        },
        tx,
      )
    },
    owner,
  )
  return beginContentCheck(id, actor, false, owner ?? undefined)
}

export async function beginContentCheck(
  id: string,
  actor: ImportActor,
  recheck = true,
  owner?: PushOwner,
) {
  const environment = requireImport(actor)
  await reconcileInboundRuns(environment)
  const runId = await withUpload(
    id,
    actor,
    async ({ tx, upload, packageId }) => {
      if (!upload.receivedAt) throw new ContentUploadError('请先上传完整的内容包。')
      const [imported] = await latestImportRun(packageId, environment, tx)
      if (
        imported?.status === 'succeeded' &&
        !(await hasUnimportedBooks(packageId, imported.data, tx))
      )
        throw new ContentUploadError('内容包已导入。')
      const [latest] = await tx
        .select({ status: contentTransferRuns.status })
        .from(contentTransferRuns)
        .where(
          and(eq(contentTransferRuns.packageId, packageId), eq(contentTransferRuns.kind, 'check')),
        )
        .orderBy(desc(contentTransferRuns.createdAt), desc(contentTransferRuns.id))
        .limit(1)
      if (latest && !recheck) return
      if (latest?.status === 'pending' || latest?.status === 'running') return
      const [run] = await tx
        .insert(contentTransferRuns)
        .values({ packageId, kind: 'check' })
        .onConflictDoNothing()
        .returning({ id: contentTransferRuns.id })
      if (!run && recheck) throw new ContentUploadError('已有内容包正在检查，请稍后再试。')
      return run?.id
    },
    owner,
  )
  if (runId) {
    try {
      await launchTransferProcess('check', runId)
    } catch {
      await db
        .update(contentTransferRuns)
        .set({ status: 'failed', failureReason: '无法开始检查，请重试。', completedAt: new Date() })
        .where(
          and(
            checkRunScope(environment),
            eq(contentTransferRuns.id, runId),
            eq(contentTransferRuns.status, 'pending'),
          ),
        )
    }
  }
  return { packageId: id }
}

export async function getContentImportEntry(actor: ImportActor) {
  const environment = getServerEnvironment().APP_ENV
  if (!contentTransferAccess(environment, actor.role).canImport) return undefined
  return countPendingImports(environment)
}

export async function readContentImports(
  actor: ImportActor,
  filters: { query?: string; status?: UploadStatus; page: number },
) {
  const environment = requireImport(actor)
  await reconcileInboundRuns(environment)
  const { query, status } = filters
  const pageSize = 30
  const matching = () =>
    importRecords(
      environment,
      and(
        uploadStatusFilter(status),
        query
          ? sql`(strpos(lower(${adminUsers.name}), lower(${query})) > 0
      or strpos(lower(${contentTransferUploads.filename}), lower(${query})) > 0
      or exists (select 1 from jsonb_array_elements(${contentTransferPackages.wordbooks}) book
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
  return { records, total, page, pageSize }
}

export async function readContentImport(id: string, actor: ImportActor) {
  const environment = requireImport(actor)
  if (!z.uuid().safeParse(id).success) return null
  await reconcileInboundRuns(environment)
  const [row] = await importRecords(environment, eq(contentTransferPackages.id, id)).limit(1)
  return row ?? null
}

export async function readImportPreview(
  id: string,
  bookCode: string | undefined,
  actor: ImportActor,
) {
  const record = await readContentImport(id, actor)
  if (record?.status !== 'ready') return null
  const [upload] = await db
    .select({ report: contentTransferUploads.report })
    .from(contentTransferUploads)
    .where(and(activeImportFilter(), eq(contentTransferUploads.packageId, id)))
  if (!upload?.report) return null
  const [book] = await db
    .select({ preview: contentTransferPreviews.preview })
    .from(contentTransferPreviews)
    .where(
      and(
        eq(contentTransferPreviews.packageId, id),
        bookCode ? eq(contentTransferPreviews.bookCode, bookCode) : undefined,
      ),
    )
    .orderBy(asc(contentTransferPreviews.position))
    .limit(1)
  return {
    report: upload.report,
    book: book?.preview,
    bookNames: record.wordbooks.map(({ code, name }) => ({ code, name })),
  }
}

export async function openImportPreviewAudio(
  id: string,
  clipId: string,
  old: boolean,
  actor: ImportActor,
  range?: string,
) {
  const environment = requireImport(actor)
  if (
    !z.uuid().safeParse(clipId).success ||
    (await readContentImport(id, actor))?.status !== 'ready'
  )
    return null
  if (old) {
    const [reference] = await db
      .select({
        assetId: sql<string>`clip->>'previousAssetId'`,
      })
      .from(contentTransferPreviews)
      .crossJoin(
        sql`lateral jsonb_array_elements(${contentTransferPreviews.preview}->'words') as word`,
      )
      .crossJoin(sql`lateral jsonb_array_elements(word->'audio') as clip`)
      .where(
        and(
          eq(contentTransferPreviews.packageId, id),
          sql`clip->>'id' = ${clipId} and clip ? 'previousAssetId'`,
        ),
      )
      .limit(1)
    if (!reference) return null
    const [asset] = await db.select().from(audioAssets).where(eq(audioAssets.id, reference.assetId))
    if (asset?.bucketRole !== 'media' || asset.objectDeletedAt) return null
    const storage = getObjectStorageProvider(asset.storageBackend)
    const access = await storage.presignGet({
      bucketRole: asset.bucketRole,
      objectKey: asset.objectKey,
    })
    const url = new URL(access.url)
    return {
      location: storage.adapterKey === 'local' ? url.pathname + url.search : access.url,
    } as const
  }
  const [upload] = await db
    .select({
      storageBackend: contentTransferUploads.storageBackend,
      clip: sql<
        import('./import-contracts').PreviewClip | null
      >`${contentTransferUploads.clips}->${clipId}::text`,
    })
    .from(contentTransferUploads)
    .where(and(activeImportFilter(), eq(contentTransferUploads.packageId, id)))
  if (!upload?.clip) return null
  const { offset, size, mimeType } = upload.clip
  const window = range ? audioByteRange(range, size) : { start: 0, end: size - 1 }
  if (!window) return { unsatisfiable: size } as const
  const { start, end } = window
  const audio = await uploadStorage(upload.storageBackend).read(importObjectKey(environment, id), {
    start: offset + start,
    end: offset + end,
  })
  if (audio.size !== end - start + 1) {
    await audio.stream.cancel()
    return null
  }
  return {
    ...audio,
    mimeType,
    contentRange: range ? `bytes ${start}-${end}/${size}` : undefined,
  } as const
}

function audioByteRange(range: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return Number.isSafeInteger(start) && start <= end ? { start, end } : null
}
