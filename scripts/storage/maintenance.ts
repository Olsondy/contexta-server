import 'dotenv/config'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { sql as databaseClient, db } from '@/db/client'
import {
  audioAssets,
  contentTransferPushNonces,
  learnerCustomAvatars,
  learningTrainingSessions,
  revisionAudioBindings,
  ttsBulkExportJobs,
  ttsBulkExportPackages,
  ttsImportItems,
  ttsImportJobs,
  ttsJobItems,
  ttsReferenceAssets,
  wordbookReleaseItems,
  wordPronunciationBindings,
} from '@/db/schema'
import { appendAuditLog, systemAuditActor } from '@/modules/audit/service'
import { abortImportTransfer, importTransferStorage } from '@/modules/content/tts/import-archive'
import { cleanupContentUploads } from '@/modules/content-transfer/import-cleanup'
import { createDrizzleLearnerAvatarRepository } from '@/modules/learner-identity/avatar-repository'
import { purgeSupersededLearnerAvatars } from '@/modules/learner-identity/avatar-service'
import {
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'

function recordedStorage(backend: string) {
  return getObjectStorageProvider(backend)
}

/** Unsubmitted uploads only. Every historical voice/preparation reference pins its input media. */
async function cleanupUnboundTtsReferences(
  storage: ObjectStorageProvider | undefined,
  cutoff: Date,
) {
  const candidates = await db
    .select()
    .from(ttsReferenceAssets)
    .where(
      and(
        lte(ttsReferenceAssets.createdAt, cutoff),
        storage ? eq(ttsReferenceAssets.storageBackend, storage.adapterKey) : undefined,
      ),
    )
  let deleted = 0
  for (const candidate of candidates)
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(ttsReferenceAssets)
        .where(eq(ttsReferenceAssets.id, candidate.id))
        .for('update')
      if (!locked) return
      const references = await tx.execute(
        sql`select 1 from tts_voice_versions where reference_asset_id = ${candidate.id} union all select 1 from tts_voice_preparations where reference_asset_id = ${candidate.id} limit 1`,
      )
      if (references.length) return
      await deleteKnownObject(storage ?? recordedStorage(locked.storageBackend), {
        bucketRole: 'media',
        objectKey: locked.objectKey,
        expectedSha256: locked.sha256,
      })
      await tx.delete(ttsReferenceAssets).where(eq(ttsReferenceAssets.id, locked.id))
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'tts.reference.purged',
          targetType: 'tts_reference_asset',
          targetId: locked.id,
          metadata: { sha256: locked.sha256 },
        },
        tx,
      )
      deleted += 1
    })
  return deleted
}

const argsSchema = z.tuple([
  z.enum(['cleanup', 'inventory', 'verify-live']),
  z.coerce.number().int().min(1).max(3650).optional(),
])

async function deleteKnownObject(
  storage: ObjectStorageProvider,
  input: Parameters<ObjectStorageProvider['deleteIfMatch']>[0],
): Promise<void> {
  try {
    await storage.deleteIfMatch(input)
  } catch (error) {
    if (error instanceof ObjectStorageError && error.category === 'not_found') return
    throw error
  }
}

async function cleanupTransferObjects(storage: ObjectStorageProvider | undefined, cutoff: Date) {
  const exports = await db
    .select({
      id: ttsBulkExportJobs.id,
      storageBackend: ttsBulkExportJobs.storageBackend,
      objectKey: ttsBulkExportJobs.objectKey,
      sha256: ttsBulkExportJobs.sha256,
    })
    .from(ttsBulkExportJobs)
    .where(
      and(
        isNull(ttsBulkExportJobs.objectPurgedAt),
        isNotNull(ttsBulkExportJobs.objectKey),
        isNotNull(ttsBulkExportJobs.sha256),
        lte(ttsBulkExportJobs.createdAt, cutoff),
        sql`${ttsBulkExportJobs.status} in ('succeeded', 'failed', 'cancelled')`,
      ),
    )
  const packages = await db
    .select({ package: ttsBulkExportPackages })
    .from(ttsBulkExportPackages)
    .innerJoin(ttsBulkExportJobs, eq(ttsBulkExportJobs.id, ttsBulkExportPackages.jobId))
    .where(
      and(
        isNull(ttsBulkExportPackages.objectPurgedAt),
        lte(ttsBulkExportJobs.createdAt, cutoff),
        sql`${ttsBulkExportJobs.status} in ('succeeded', 'failed', 'cancelled')`,
      ),
    )
  const expiredImport = and(
    isNull(ttsImportJobs.objectPurgedAt),
    lte(ttsImportJobs.createdAt, cutoff),
    or(
      sql`${ttsImportJobs.status} in ('succeeded', 'failed', 'cancelled')`,
      and(eq(ttsImportJobs.status, 'pending'), isNull(ttsImportJobs.uploadCompletedAt)),
    ),
  )
  const imports = await db.select({ id: ttsImportJobs.id }).from(ttsImportJobs).where(expiredImport)

  let purged = 0
  for (const candidate of exports) {
    if (!candidate.objectKey || !candidate.sha256) continue
    if (!candidate.storageBackend) throw new Error('导出文件缺少存储后端记录')
    await deleteKnownObject(storage ?? recordedStorage(candidate.storageBackend), {
      bucketRole: 'transfer',
      objectKey: candidate.objectKey,
      expectedSha256: candidate.sha256,
    })
    await db.transaction(async (tx) => {
      await tx
        .update(ttsBulkExportJobs)
        .set({ objectPurgedAt: new Date(), updatedAt: new Date() })
        .where(
          and(eq(ttsBulkExportJobs.id, candidate.id), isNull(ttsBulkExportJobs.objectPurgedAt)),
        )
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'tts_transfer_object.purged',
          targetType: 'tts_export_job',
          targetId: candidate.id,
          metadata: { sha256: candidate.sha256, retentionCutoff: cutoff.toISOString() },
        },
        tx,
      )
    })
    purged += 1
  }
  for (const { package: pack } of packages) {
    await deleteKnownObject(storage ?? recordedStorage(pack.storageBackend), {
      bucketRole: 'transfer',
      objectKey: pack.objectKey,
      expectedSha256: pack.sha256,
    })
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(ttsBulkExportPackages)
        .set({ objectPurgedAt: new Date() })
        .where(
          and(
            eq(ttsBulkExportPackages.jobId, pack.jobId),
            eq(ttsBulkExportPackages.number, pack.number),
            isNull(ttsBulkExportPackages.objectPurgedAt),
          ),
        )
        .returning({ jobId: ttsBulkExportPackages.jobId })
      if (!updated) return
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'tts_transfer_object.purged',
          targetType: 'tts_export_job',
          targetId: pack.jobId,
          metadata: {
            packageNumber: pack.number,
            sha256: pack.sha256,
            retentionCutoff: cutoff.toISOString(),
          },
        },
        tx,
      )
      purged++
    })
  }
  for (const { id } of imports) {
    await db.transaction(async (tx) => {
      const [candidate] = await tx
        .select()
        .from(ttsImportJobs)
        .where(and(eq(ttsImportJobs.id, id), expiredImport))
        .for('update')
      if (!candidate) return
      const provider = storage ?? recordedStorage(candidate.storageBackend)
      if (candidate.uploadId) {
        await abortImportTransfer(provider, {
          objectKey: candidate.objectKey,
          uploadId: candidate.uploadId,
        })
        await importTransferStorage(provider).delete(candidate.objectKey)
      } else if (candidate.sha256) {
        await deleteKnownObject(provider, {
          bucketRole: 'transfer',
          objectKey: candidate.objectKey,
          expectedSha256: candidate.sha256,
        })
      }
      await tx
        .update(ttsImportJobs)
        .set({
          status: candidate.status === 'pending' ? 'cancelled' : candidate.status,
          objectPurgedAt: new Date(),
          completedAt: candidate.status === 'pending' ? new Date() : undefined,
          lastError:
            candidate.status === 'pending' ? '上传意图超过保留期，临时对象已清理' : undefined,
          updatedAt: new Date(),
        })
        .where(and(eq(ttsImportJobs.id, candidate.id), isNull(ttsImportJobs.objectPurgedAt)))
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'tts_transfer_object.purged',
          targetType: 'tts_import_job',
          targetId: candidate.id,
          metadata: { sha256: candidate.sha256, retentionCutoff: cutoff.toISOString() },
        },
        tx,
      )
      purged += 1
    })
  }
  return purged
}

async function cleanupUnreferencedMedia(storage: ObjectStorageProvider | undefined, cutoff: Date) {
  const importOrphans = await db
    .select({
      id: ttsImportItems.id,
      storageBackend: ttsImportJobs.storageBackend,
      objectKey: ttsImportItems.mediaObjectKey,
      sha256: ttsImportItems.mediaSha256,
    })
    .from(ttsImportItems)
    .innerJoin(ttsImportJobs, eq(ttsImportJobs.id, ttsImportItems.ttsImportJobId))
    .where(
      and(
        eq(ttsImportItems.resultCode, 'IMPORTED_CLEANUP_PENDING'),
        isNotNull(ttsImportItems.mediaObjectKey),
        isNotNull(ttsImportItems.mediaSha256),
        lte(ttsImportItems.createdAt, cutoff),
      ),
    )
  let deleted = 0
  for (const orphan of importOrphans) {
    if (!orphan.objectKey || !orphan.sha256) continue
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          id: ttsImportItems.id,
          objectKey: ttsImportItems.mediaObjectKey,
          sha256: ttsImportItems.mediaSha256,
        })
        .from(ttsImportItems)
        .where(
          and(
            eq(ttsImportItems.id, orphan.id),
            eq(ttsImportItems.resultCode, 'IMPORTED_CLEANUP_PENDING'),
          ),
        )
        .for('update')
      if (!locked?.objectKey || !locked.sha256) return
      await deleteKnownObject(storage ?? recordedStorage(orphan.storageBackend), {
        bucketRole: 'media',
        objectKey: locked.objectKey,
        expectedSha256: locked.sha256,
      })
      const [cleared] = await tx
        .update(ttsImportItems)
        .set({ mediaObjectKey: null, mediaSha256: null, resultCode: 'IMPORTED' })
        .where(
          and(
            eq(ttsImportItems.id, orphan.id),
            eq(ttsImportItems.resultCode, 'IMPORTED_CLEANUP_PENDING'),
          ),
        )
        .returning({ id: ttsImportItems.id })
      if (!cleared) return
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'audio_orphan_object.deleted',
          targetType: 'tts_import_item',
          targetId: orphan.id,
          metadata: { sha256: orphan.sha256, retentionCutoff: cutoff.toISOString() },
        },
        tx,
      )
      deleted += 1
    })
  }
  const candidates = await db
    .select({
      id: audioAssets.id,
      storageBackend: audioAssets.storageBackend,
      objectKey: audioAssets.objectKey,
      sha256: audioAssets.sha256,
    })
    .from(audioAssets)
    .where(
      and(
        eq(audioAssets.bucketRole, 'media'),
        isNull(audioAssets.objectDeletedAt),
        lte(audioAssets.createdAt, cutoff),
      ),
    )

  for (const candidate of candidates) {
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({
          id: audioAssets.id,
          storageBackend: audioAssets.storageBackend,
          objectKey: audioAssets.objectKey,
          sha256: audioAssets.sha256,
          sourceType: audioAssets.sourceType,
          sourceRefId: audioAssets.sourceRefId,
        })
        .from(audioAssets)
        .where(and(eq(audioAssets.id, candidate.id), isNull(audioAssets.objectDeletedAt)))
        .for('update')
      if (!locked) return
      const references = await tx.execute(sql`
        select exists(
          select 1 from ${revisionAudioBindings}
          where ${revisionAudioBindings.audioAssetId} = ${locked.id}
        ) or exists (
          select 1 from ${wordPronunciationBindings}
          where ${wordPronunciationBindings.audioAssetId} = ${locked.id}
        ) or exists(
          select 1 from ${ttsJobItems}
          where ${ttsJobItems.audioAssetId} = ${locked.id}
             or (${locked.sourceType} = 'tts_generation' and ${ttsJobItems.id} = ${locked.sourceRefId})
        ) or exists(
          select 1 from ${ttsImportItems}
          where ${ttsImportItems.audioAssetId} = ${locked.id}
             or (${locked.sourceType} = 'external_import' and ${ttsImportItems.id} = ${locked.sourceRefId})
        ) or exists(
          select 1 from ${wordbookReleaseItems}
          where ${wordbookReleaseItems.contentSnapshot}::text like ${`%${locked.id}%`}
        ) or exists(
          select 1 from ${learningTrainingSessions}
          where ${learningTrainingSessions.contentSnapshot}::text like ${`%${locked.id}%`}
        ) as referenced
      `)
      if (references[0]?.referenced === true) return
      await deleteKnownObject(storage ?? recordedStorage(locked.storageBackend), {
        bucketRole: 'media',
        objectKey: locked.objectKey,
        expectedSha256: locked.sha256,
      })
      const [marked] = await tx
        .update(audioAssets)
        .set({ objectDeletedAt: new Date() })
        .where(and(eq(audioAssets.id, candidate.id), isNull(audioAssets.objectDeletedAt)))
        .returning({ id: audioAssets.id })
      if (!marked) return
      await appendAuditLog(
        systemAuditActor,
        {
          action: 'audio_asset.object_deleted',
          targetType: 'audio_asset',
          targetId: candidate.id,
          metadata: { sha256: locked.sha256, retentionCutoff: cutoff.toISOString() },
        },
        tx,
      )
      deleted += 1
    })
  }
  return deleted
}

async function inventory() {
  const rows = await db
    .select({
      audioAssetId: audioAssets.id,
      storageBackend: audioAssets.storageBackend,
      objectKey: audioAssets.objectKey,
      sha256: audioAssets.sha256,
      byteSize: audioAssets.byteSize,
      mimeType: audioAssets.mimeType,
    })
    .from(audioAssets)
    .where(and(eq(audioAssets.bucketRole, 'media'), isNull(audioAssets.objectDeletedAt)))
  for (const row of rows) process.stdout.write(`${JSON.stringify(row)}\n`)
  for (const row of await liveAvatarObjects()) {
    process.stdout.write(`${JSON.stringify({ ...row, mimeType: 'image/webp' })}\n`)
  }
  for (const row of await liveTtsReferences()) process.stdout.write(`${JSON.stringify(row)}\n`)
}

async function liveTtsReferences() {
  return db
    .select({
      referenceAssetId: ttsReferenceAssets.id,
      storageBackend: ttsReferenceAssets.storageBackend,
      objectKey: ttsReferenceAssets.objectKey,
      sha256: ttsReferenceAssets.sha256,
      byteSize: ttsReferenceAssets.byteSize,
      mimeType: ttsReferenceAssets.mimeType,
    })
    .from(ttsReferenceAssets)
}

/** Learner avatars that still own an object, including ones awaiting the next cleanup. */
async function liveAvatarObjects() {
  return db
    .select({
      learnerAvatarId: learnerCustomAvatars.id,
      storageBackend: learnerCustomAvatars.storageBackend,
      objectKey: learnerCustomAvatars.objectKey,
      sha256: learnerCustomAvatars.sha256,
      byteSize: learnerCustomAvatars.byteSize,
    })
    .from(learnerCustomAvatars)
    .where(isNull(learnerCustomAvatars.objectDeletedAt))
}

async function verifyLive(storage?: ObjectStorageProvider) {
  const rows = await db
    .select({
      id: audioAssets.id,
      storageBackend: audioAssets.storageBackend,
      objectKey: audioAssets.objectKey,
      sha256: audioAssets.sha256,
    })
    .from(audioAssets)
    .where(and(eq(audioAssets.bucketRole, 'media'), isNull(audioAssets.objectDeletedAt)))
  let verified = 0
  for (const row of [
    ...rows,
    ...(await liveAvatarObjects()).map((avatar) => ({ ...avatar, id: avatar.learnerAvatarId })),
    ...(await liveTtsReferences()).map((reference) => ({
      ...reference,
      id: reference.referenceAssetId,
    })),
  ]) {
    const object = await (storage ?? recordedStorage(row.storageBackend)).getObject({
      bucketRole: 'media',
      objectKey: row.objectKey,
      expectedSha256: row.sha256,
    })
    if (sha256Bytes(object.bytes) !== row.sha256) throw new Error(`Hash mismatch: ${row.id}`)
    verified += 1
  }
  process.stdout.write(`${JSON.stringify({ verified })}\n`)
}

export async function runStorageCleanup(input: {
  storage?: ObjectStorageProvider
  now?: Date
  transferRetentionDays?: number
  mediaRetentionDays?: number
}) {
  const now = input.now ?? new Date()
  const transferCutoff = new Date(now.getTime() - (input.transferRetentionDays ?? 7) * 86_400_000)
  const mediaCutoff = new Date(now.getTime() - (input.mediaRetentionDays ?? 30) * 86_400_000)
  const expiredNonces = await db
    .delete(contentTransferPushNonces)
    .where(lte(contentTransferPushNonces.expiresAt, now))
  return {
    pushNoncesDeleted: expiredNonces.count,
    transferPurged:
      (await cleanupTransferObjects(input.storage, transferCutoff)) +
      (await cleanupContentUploads(now, input.storage)),
    mediaDeleted: await cleanupUnreferencedMedia(input.storage, mediaCutoff),
    referencesDeleted: await cleanupUnboundTtsReferences(
      input.storage,
      new Date(now.getTime() - 7 * 86_400_000),
    ),
    avatarsDeleted: await purgeSupersededLearnerAvatars({
      repository: createDrizzleLearnerAvatarRepository(),
      storage: input.storage,
      now: () => now,
    }),
  }
}

async function main() {
  const [command, retentionDays] = argsSchema.parse(process.argv.slice(2))
  if (command === 'inventory') return inventory()
  if (command === 'verify-live') return verifyLive()
  const result = await runStorageCleanup({ transferRetentionDays: retentionDays })
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'storage maintenance failed'}\n`,
      )
      process.exitCode = 1
    })
    .finally(() => databaseClient.end())
}
