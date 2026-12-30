import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  audioAssets,
  auditLogs,
  revisionAudioBindings,
  ttsImportItems,
  ttsImportJobs,
  wordRevisions,
  words,
} from '@/db/schema'
import {
  JOB_LOCK_STALE_MS,
  startJobLockRenewal,
  WORKER_LOST_EXHAUSTED_MESSAGE,
} from '@/lib/job-lock-renewal'
import { appendAuditLog, type DbTransaction, systemAuditActor } from '@/modules/audit/service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import {
  assertObjectStorageWritable,
  getObjectStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  sha256Bytes,
} from '@/modules/object-storage'
import { AudioMediaValidationError, validateAudioMedia } from './audio-validation'
import { importTransferStorage, TtsImportChecksum, ttsImportArchive } from './import-archive'
import { parseTtsImportPackage, TtsImportPackageError } from './import-contracts'
import { audioPackageObjectFilter } from './import-service'
import { extractTtsSourceInputs } from './source-inputs'
import {
  appendWordPronunciation,
  loadCurrentPronunciations,
  loadDefaultPronunciations,
  lockPronunciationWords,
  pronunciationAccent,
  pronunciationReading,
  readingFacts,
} from './word-pronunciation'

const importSliceMs = 30_000
const archiveVerifiedAction = 'tts_import.archive_verified'
// A Worker slot keeps only its current checksum between slices. Completed verification is durable.
const pausedChecksums = new Map<string, { jobId: string; checksum: TtsImportChecksum }>()

type ClaimedImportJob = {
  id: string
  workerId: string
  lockOwner: string
  attempt: number
  maxAttempts: number
  requestedByAdminUserId: string
  storageBackend: string
  objectKey: string
  sha256: string | null
  uploadId: string | null
  uploadFingerprint: string | null
  byteSize: number
  itemCount: number
  archiveVerified: boolean
}

/** Settles abandoned jobs without attempts left: no claim can recover them. */
async function failExhaustedStaleImportJobs(tx: DbTransaction, now: Date) {
  const jobs = await tx
    .update(ttsImportJobs)
    .set({
      status: 'failed',
      lastError: WORKER_LOST_EXHAUSTED_MESSAGE,
      completedAt: now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(
      and(
        audioPackageObjectFilter,
        eq(ttsImportJobs.status, 'running'),
        lte(ttsImportJobs.lockedAt, new Date(now.getTime() - JOB_LOCK_STALE_MS)),
        sql`${ttsImportJobs.attempts} >= ${ttsImportJobs.maxAttempts}`,
      ),
    )
    .returning({ id: ttsImportJobs.id })
  if (jobs.length === 0) return
  await tx
    .update(ttsImportItems)
    .set({
      status: 'failed',
      outcome: 'failed',
      resultCode: 'WORKER_LOST',
      lastError: WORKER_LOST_EXHAUSTED_MESSAGE,
      completedAt: now,
    })
    .where(
      and(
        inArray(
          ttsImportItems.ttsImportJobId,
          jobs.map((job) => job.id),
        ),
        eq(ttsImportItems.status, 'running'),
      ),
    )
}

async function claimNextImportJob(
  workerId: string,
  now: Date,
  verifyingJobId?: string,
): Promise<ClaimedImportJob | null> {
  return db.transaction(async (tx) => {
    await failExhaustedStaleImportJobs(tx, now)
    const [job] = await tx
      .select()
      .from(ttsImportJobs)
      .where(
        and(
          audioPackageObjectFilter,
          sql`${ttsImportJobs.uploadCompletedAt} is not null`,
          or(
            and(eq(ttsImportJobs.status, 'pending'), lte(ttsImportJobs.availableAt, now)),
            and(
              eq(ttsImportJobs.status, 'running'),
              lte(ttsImportJobs.lockedAt, new Date(now.getTime() - JOB_LOCK_STALE_MS)),
            ),
          ),
          sql`${ttsImportJobs.attempts} < ${ttsImportJobs.maxAttempts}`,
        ),
      )
      .orderBy(
        ...(verifyingJobId ? [sql`${ttsImportJobs.id} = ${verifyingJobId} desc`] : []),
        asc(ttsImportJobs.availableAt),
        asc(ttsImportJobs.createdAt),
      )
      .limit(1)
      .for('update', { skipLocked: true })
    if (!job) return null
    const attempt = job.attempts + 1
    const lockOwner = randomUUID()
    const [verification] = job.sha256
      ? await tx
          .select({ id: auditLogs.id })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.targetType, 'tts_import_job'),
              eq(auditLogs.targetId, job.id),
              eq(auditLogs.action, archiveVerifiedAction),
              sql`${auditLogs.metadata}->>'sha256' = ${job.sha256}`,
            ),
          )
          .limit(1)
      : []

    await tx
      .update(ttsImportJobs)
      .set({
        status: 'running',
        attempts: attempt,
        lockedBy: lockOwner,
        lockedAt: now,
        startedAt: job.startedAt ?? now,
        updatedAt: now,
      })
      .where(eq(ttsImportJobs.id, job.id))
    return {
      id: job.id,
      workerId,
      lockOwner,
      attempt,
      maxAttempts: job.maxAttempts,
      requestedByAdminUserId: job.requestedByAdminUserId,
      storageBackend: job.storageBackend,
      objectKey: job.objectKey,
      sha256: job.sha256,
      uploadId: job.uploadId,
      uploadFingerprint: job.uploadFingerprint,
      byteSize: job.byteSize,
      itemCount: job.itemCount,
      archiveVerified: Boolean(verification),
    }
  })
}

async function renewImportLock(claim: ClaimedImportJob): Promise<boolean> {
  const now = new Date()
  const renewed = await db
    .update(ttsImportJobs)
    .set({ lockedAt: now, updatedAt: now })
    .where(claimFilter(claim))
    .returning({ id: ttsImportJobs.id })
  return renewed.length === 1
}

function claimFilter(claim: ClaimedImportJob) {
  return and(
    eq(ttsImportJobs.id, claim.id),
    eq(ttsImportJobs.status, 'running'),
    eq(ttsImportJobs.lockedBy, claim.lockOwner),
    eq(ttsImportJobs.attempts, claim.attempt),
  )
}

class ImportClaimLost extends Error {}

async function lockClaim(tx: DbTransaction, claim: ClaimedImportJob) {
  const [owned] = await tx
    .select({ id: ttsImportJobs.id })
    .from(ttsImportJobs)
    .where(claimFilter(claim))
    .for('update')
  if (!owned) throw new ImportClaimLost('配音包导入任务租约已失效')
}

type ManifestRow = Awaited<ReturnType<typeof parseTtsImportPackage>>['audioRows'][number]

async function loadCandidate(
  tx: DbTransaction,
  row: ManifestRow,
  frozenReading?: ReturnType<typeof readingFacts>,
  lock = false,
) {
  const accent = pronunciationAccent(row.contentType)
  if (accent) {
    const [legacy] =
      'revisionId' in row
        ? await tx
            .select({ wordId: wordRevisions.wordId })
            .from(wordRevisions)
            .where(eq(wordRevisions.id, row.revisionId))
        : []
    const wordId = 'wordId' in row ? row.wordId : legacy?.wordId
    if (!wordId) throw new TtsImportPackageError('目标词条不存在', 'REVISION_NOT_FOUND')
    const [word] = lock
      ? await lockPronunciationWords([wordId], tx)
      : await tx
          .select({ lemma: words.lemma, archivedAt: words.archivedAt })
          .from(words)
          .where(eq(words.id, wordId))
    if (!word || word.archivedAt)
      throw new TtsImportPackageError('目标词条不可用', 'REVISION_NOT_FOUND')
    const hash = stableGenerationHash(word.lemma)
    if (word.lemma !== row.word || hash !== row.sourceTextHash || row.text !== word.lemma)
      throw new TtsImportPackageError('目标词条已经变化', 'SOURCE_TEXT_CHANGED')
    if (row.accent !== accent || row.slotInstanceKey !== row.contentType || row.contentRef !== null)
      throw new TtsImportPackageError('清单发音位置与口音不匹配', 'ITEM_MISMATCH')
    const reading =
      frozenReading ??
      ('phonetic' in row
        ? readingFacts(row.phonetic)
        : pronunciationReading((await loadDefaultPronunciations([wordId], tx)).get(wordId), accent))
    return {
      wordId,
      accent,
      revisionId: null,
      contentType: row.contentType,
      slotInstanceKey: row.slotInstanceKey,
      contentRef: null,
      sourceTextHash: hash,
      reading,
    }
  }
  if (!('revisionId' in row)) throw new TtsImportPackageError('清单缺少目标版本', 'ITEM_MISMATCH')
  if (lock) {
    await tx
      .select({ id: wordRevisions.id })
      .from(wordRevisions)
      .where(eq(wordRevisions.id, row.revisionId))
      .for('update')
  }
  const content = await loadRevisionContentPackage(row.revisionId, tx)
  if (!content) throw new TtsImportPackageError('目标内容版本不存在', 'REVISION_NOT_FOUND')
  if (content.revision.lemma !== row.word) {
    throw new TtsImportPackageError('清单单词与目标内容版本不匹配', 'ITEM_MISMATCH')
  }
  const capability: RecipeTtsCapability = {
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [{ slotKey: row.contentType, language: row.language, accent: row.accent }],
    autoGenerateByDefault: false,
  }
  const source = extractTtsSourceInputs({
    capability,
    packageValue: content.packageValue,
    lemma: content.revision.lemma,
  }).find(
    (item) => item.slotInstanceKey === row.slotInstanceKey && item.contentRef === row.contentRef,
  )
  if (!source || source.sourceTextHash !== row.sourceTextHash) {
    throw new TtsImportPackageError('目标内容文本已经变化', 'SOURCE_TEXT_CHANGED')
  }
  return {
    revisionId: row.revisionId,
    wordId: null,
    accent: null,
    contentType: row.contentType,
    slotInstanceKey: row.slotInstanceKey,
    contentRef: source.contentRef,
    sourceTextHash: source.sourceTextHash,
    reading: undefined,
  }
}

function itemFailure(error: unknown): {
  outcome: 'rejected' | 'failed'
  code: string
  message: string
} {
  if (error instanceof TtsImportPackageError) {
    return { outcome: 'rejected', code: error.code, message: error.message }
  }
  if (error instanceof AudioMediaValidationError) {
    return { outcome: 'rejected', code: error.code, message: error.message }
  }
  if (error instanceof ObjectStorageError) {
    return {
      outcome: 'failed',
      code: `OBJECT_STORAGE_${error.category.toUpperCase()}`,
      message: '对象存储处理失败',
    }
  }
  return { outcome: 'failed', code: 'ITEM_PROCESSING_FAILED', message: '音频项目处理失败' }
}

async function markItemFailed(tx: DbTransaction, itemId: string, error: unknown): Promise<void> {
  const failure = itemFailure(error)
  await tx
    .update(ttsImportItems)
    .set({
      status: 'failed',
      outcome: failure.outcome,
      resultCode: failure.code,
      lastError: failure.message,
      completedAt: new Date(),
    })
    .where(eq(ttsImportItems.id, itemId))
}

async function bindImportedAudio(input: {
  claim: ClaimedImportJob
  importItemId: string
  row: ManifestRow
  frozenReading?: ReturnType<typeof readingFacts>
  stored: Awaited<ReturnType<ObjectStorageProvider['putImmutable']>>
  durationMs: number
}): Promise<{ audioAssetId: string; storedObjectReferenced: boolean }> {
  return db.transaction(async (tx) => {
    await lockClaim(tx, input.claim)
    const candidate = await loadCandidate(tx, input.row, input.frozenReading, true)
    const wordBinding = candidate.wordId
      ? (await loadCurrentPronunciations([candidate.wordId], tx)).find(
          ({ binding }) =>
            binding.accent === candidate.accent &&
            binding.readingKey === candidate.reading.readingKey,
        )
      : undefined
    const [revisionBinding] = candidate.revisionId
      ? await tx
          .select()
          .from(revisionAudioBindings)
          .where(
            and(
              eq(revisionAudioBindings.wordRevisionId, candidate.revisionId),
              eq(revisionAudioBindings.slotInstanceKey, candidate.slotInstanceKey),
              inArray(revisionAudioBindings.status, ['active', 'stale']),
            ),
          )
          .for('update')
      : []
    const currentBinding = wordBinding?.binding ?? revisionBinding
    if (
      currentBinding?.status === 'active' &&
      currentBinding.sourceTextHash === candidate.sourceTextHash &&
      !wordBinding?.asset.objectDeletedAt
    ) {
      throw new TtsImportPackageError('音频槽位已经由其他任务补全', 'BINDING_ALREADY_FILLED')
    }
    const [createdAsset] = await tx
      .insert(audioAssets)
      .values({
        storageBackend: input.stored.storageBackend,
        bucketRole: 'media',
        objectKey: input.stored.objectKey,
        sha256: input.stored.sha256,
        mimeType: 'audio/mpeg',
        byteSize: input.stored.byteSize,
        durationMs: input.durationMs,
        sourceType: 'external_import',
        sourceRefId: input.importItemId,
      })
      .onConflictDoNothing({
        target: [audioAssets.sha256, audioAssets.mimeType],
        where: sql`${audioAssets.objectDeletedAt} is null`,
      })
      .returning({
        id: audioAssets.id,
        storageBackend: audioAssets.storageBackend,
        objectKey: audioAssets.objectKey,
      })
    const asset =
      createdAsset ??
      (
        await tx
          .select({
            id: audioAssets.id,
            storageBackend: audioAssets.storageBackend,
            objectKey: audioAssets.objectKey,
          })
          .from(audioAssets)
          .where(
            and(
              eq(audioAssets.sha256, input.stored.sha256),
              eq(audioAssets.mimeType, 'audio/mpeg'),
              isNull(audioAssets.objectDeletedAt),
            ),
          )
          .limit(1)
      )[0]
    if (!asset) throw new Error('音频资产写入失败')
    const bindingVersion = (currentBinding?.bindingVersion ?? 0) + 1
    const facts = {
      sourceTextHash: candidate.sourceTextHash,
      audioAssetId: asset.id,
      boundByTtsImportItemId: input.importItemId,
    }
    if (candidate.wordId && candidate.accent) {
      await appendWordPronunciation(tx, wordBinding?.binding, {
        ...facts,
        wordId: candidate.wordId,
        accent: candidate.accent,
        ...candidate.reading,
      })
    } else if (candidate.revisionId) {
      if (revisionBinding) {
        await tx
          .update(revisionAudioBindings)
          .set({ status: 'superseded' })
          .where(eq(revisionAudioBindings.id, revisionBinding.id))
      }
      await tx.insert(revisionAudioBindings).values({
        ...facts,
        wordRevisionId: candidate.revisionId,
        slotKey: candidate.contentType,
        slotInstanceKey: candidate.slotInstanceKey,
        contentRef: candidate.contentRef,
        bindingVersion,
      })
    }
    await tx
      .update(ttsImportItems)
      .set({
        status: 'succeeded',
        outcome: 'succeeded',
        resultCode: 'IMPORTED',
        audioAssetId: asset.id,
        lastError: null,
        completedAt: new Date(),
      })
      .where(eq(ttsImportItems.id, input.importItemId))
    await appendAuditLog(
      { adminUserId: input.claim.requestedByAdminUserId },
      {
        action: candidate.wordId ? 'word.pronunciation_imported' : 'word_revision.tts_imported',
        targetType: candidate.wordId ? 'word' : 'word_revision',
        targetId: candidate.wordId ?? candidate.revisionId ?? input.importItemId,
        metadata: {
          ttsImportJobId: input.claim.id,
          ttsImportItemId: input.importItemId,
          slotInstanceKey: candidate.slotInstanceKey,
          sourceTextHash: candidate.sourceTextHash,
          audioAssetId: asset.id,
          bindingVersion,
        },
      },
      tx,
    )
    return {
      audioAssetId: asset.id,
      storedObjectReferenced:
        createdAsset !== undefined ||
        (asset.storageBackend === input.stored.storageBackend &&
          asset.objectKey === input.stored.objectKey),
    }
  })
}

async function finishPackageFailure(input: {
  claim: ClaimedImportJob
  error: unknown
}): Promise<'pending' | 'failed'> {
  const retryable = input.error instanceof ObjectStorageError && input.error.retryable
  const retry = retryable && input.claim.attempt < input.claim.maxAttempts
  const now = new Date()
  await db
    .update(ttsImportJobs)
    .set({
      status: retry ? 'pending' : 'failed',
      availableAt: retry
        ? new Date(now.getTime() + Math.min(60_000, 2 ** input.claim.attempt * 1_000))
        : undefined,
      lastError:
        input.error instanceof TtsImportPackageError
          ? `${input.error.code}: ${input.error.message}`
          : input.error instanceof ObjectStorageError
            ? `OBJECT_STORAGE_${input.error.category.toUpperCase()}: 对象存储处理失败`
            : '导入包处理失败',
      completedAt: retry ? null : now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(claimFilter(input.claim))
  return retry ? 'pending' : 'failed'
}

async function yieldImportJob(claim: ClaimedImportJob) {
  const now = new Date()
  // Acquiring a lease reserves an attempt for crash recovery. A planned yield refunds it.
  const [released] = await db
    .update(ttsImportJobs)
    .set({
      status: 'pending',
      attempts: claim.attempt - 1,
      availableAt: now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(claimFilter(claim))
    .returning({ id: ttsImportJobs.id })
  if (!released) throw new ImportClaimLost('配音包导入任务租约已失效')
  return { status: 'yielded' as const, ttsImportJobId: claim.id }
}

async function recordArchiveVerification(claim: ClaimedImportJob, sha256: string) {
  await db.transaction(async (tx) => {
    await lockClaim(tx, claim)
    await tx.update(ttsImportJobs).set({ sha256, updatedAt: new Date() }).where(claimFilter(claim))
    // Old uploads register a SHA-256 on receipt. The verification event proves it was checked.
    await appendAuditLog(
      systemAuditActor,
      {
        action: archiveVerifiedAction,
        targetType: 'tts_import_job',
        targetId: claim.id,
        metadata: { sha256 },
      },
      tx,
    )
  })
}

export async function processNextTtsImportJob(input: {
  workerId: string
  storage?: ObjectStorageProvider
  now?: Date
  signal?: AbortSignal
  sliceBudgetMs?: number
  monotonicNow?: () => number
}): Promise<{
  status: 'idle' | 'yielded' | 'retrying' | 'succeeded' | 'failed'
  ttsImportJobId?: string
}> {
  if (input.signal?.aborted) return { status: 'idle' }
  if (input.storage) {
    try {
      await assertObjectStorageWritable(input.storage)
    } catch {
      return { status: 'idle' }
    }
  }
  const paused = pausedChecksums.get(input.workerId)
  const claim = await claimNextImportJob(input.workerId, input.now ?? new Date(), paused?.jobId)
  if (!claim) return { status: 'idle' }
  pausedChecksums.delete(input.workerId)
  const clock = input.monotonicNow ?? (() => performance.now())
  const deadline = clock() + (input.sliceBudgetMs ?? importSliceMs)
  const shouldYield = () => input.signal?.aborted || clock() >= deadline
  const stopLockRenewal = startJobLockRenewal({
    renew: () => renewImportLock(claim),
    context: { ttsImportJobId: claim.id, workerId: claim.workerId },
  })
  let archive: Awaited<ReturnType<typeof ttsImportArchive>> | undefined
  try {
    if (input.signal?.aborted) return await yieldImportJob(claim)
    const storage = input.storage ?? getObjectStorageProvider(claim.storageBackend)
    if (storage.adapterKey !== claim.storageBackend) {
      throw new ObjectStorageError({
        message: '冻结的对象存储适配器不可用',
        category: 'invalid_request',
        retryable: false,
      })
    }
    await assertObjectStorageWritable(storage)
    archive = await ttsImportArchive(storage, claim)
    if (!claim.archiveVerified) {
      const checksum = paused?.jobId === claim.id ? paused.checksum : new TtsImportChecksum()
      const verified = await archive
        .verify(checksum, shouldYield, input.signal)
        .catch((error: unknown) => {
          if (input.signal?.aborted && error === input.signal.reason) return null
          throw error
        })
      if (!verified) {
        if (checksum.offset < claim.byteSize)
          pausedChecksums.set(input.workerId, { jobId: claim.id, checksum })
        return await yieldImportJob(claim)
      }
      await recordArchiveVerification(claim, verified)
    }
    if (shouldYield()) return await yieldImportJob(claim)
    const signingSecret = process.env.BETTER_AUTH_SECRET
    if (!signingSecret || signingSecret.length < 32) {
      throw new TtsImportPackageError('配音包签名配置不可用', 'SIGNING_UNAVAILABLE')
    }
    const source = archive
    const { audioRows, readAudio } = await parseTtsImportPackage(source, signingSecret, {
      size: source.size,
      read: (offset, length, into) => source.read(offset, length, into, input.signal),
    })
    if (!claim.itemCount) {
      await db.transaction(async (tx) => {
        await lockClaim(tx, claim)
        for (let offset = 0; offset < audioRows.length; offset += 500) {
          await tx
            .insert(ttsImportItems)
            .values(
              audioRows.slice(offset, offset + 500).map((row) => ({
                ttsImportJobId: claim.id,
                manifestItemId: row.itemId,
                slotInstanceKey: row.slotInstanceKey,
                sourceTextHash: row.sourceTextHash,
                status: 'running' as const,
              })),
            )
            .onConflictDoNothing({
              target: [ttsImportItems.ttsImportJobId, ttsImportItems.manifestItemId],
            })
        }
        await tx
          .update(ttsImportJobs)
          .set({ itemCount: audioRows.length })
          .where(claimFilter(claim))
      })
    }
    const itemRows = await db
      .select({
        id: ttsImportItems.id,
        manifestItemId: ttsImportItems.manifestItemId,
        status: ttsImportItems.status,
      })
      .from(ttsImportItems)
      .where(eq(ttsImportItems.ttsImportJobId, claim.id))
    const itemByManifest = new Map(itemRows.map((item) => [item.manifestItemId, item]))
    // Each slice settles at least one file, however long opening the package took.
    let settledInSlice = 0
    for (const row of audioRows) {
      const importItem = itemByManifest.get(row.itemId)
      if (!importItem) throw new Error('配音包缺少登记的导入项目')
      if (importItem.status !== 'running') continue
      if (input.signal?.aborted || (settledInSlice > 0 && shouldYield()))
        return await yieldImportJob(claim)
      settledInSlice++
      const importItemId = importItem.id
      try {
        const candidate = await db.transaction(async (tx) => {
          await lockClaim(tx, claim)
          return loadCandidate(tx, row)
        })
        const bytes = await readAudio(row.audioFile, true)
        const media = validateAudioMedia({ bytes, mimeType: 'audio/mpeg' })
        const hash = sha256Bytes(bytes)
        const stored = await storage.putImmutable({
          bucketRole: 'media',
          objectKey: `tts/import/${hash}.mp3`,
          bytes,
          mimeType: 'audio/mpeg',
        })
        if (stored.bucketRole !== 'media' || stored.mimeType !== 'audio/mpeg') {
          throw new Error('对象存储返回了不兼容的音频元数据')
        }
        await db.transaction(async (tx) => {
          await lockClaim(tx, claim)
          await tx
            .update(ttsImportItems)
            .set({
              wordRevisionId: candidate.revisionId,
              wordId: candidate.wordId,
              ...candidate.reading,
              slotInstanceKey: candidate.slotInstanceKey,
              sourceTextHash: candidate.sourceTextHash,
              mediaObjectKey: stored.objectKey,
              mediaSha256: stored.sha256,
            })
            .where(eq(ttsImportItems.id, importItemId))
        })
        const binding = await bindImportedAudio({
          frozenReading: candidate.reading,
          claim,
          importItemId,
          row,
          stored,
          durationMs: media.durationMs,
        })
        if (!binding.storedObjectReferenced) {
          try {
            await storage.deleteIfMatch({
              bucketRole: 'media',
              objectKey: stored.objectKey,
              expectedSha256: stored.sha256,
            })
            await db
              .update(ttsImportItems)
              .set({ mediaObjectKey: null, mediaSha256: null })
              .where(eq(ttsImportItems.id, importItemId))
          } catch {
            await db
              .update(ttsImportItems)
              .set({ resultCode: 'IMPORTED_CLEANUP_PENDING' })
              .where(eq(ttsImportItems.id, importItemId))
          }
        }
      } catch (error) {
        if (error instanceof ImportClaimLost) throw error
        if (
          error instanceof ObjectStorageError &&
          error.retryable &&
          claim.attempt < claim.maxAttempts
        )
          throw error
        await db.transaction(async (tx) => {
          await lockClaim(tx, claim)
          await markItemFailed(tx, importItemId, error)
        })
      }
    }
    const [counts] = await db
      .select({
        total: sql<number>`count(*)::int`,
        succeeded: sql<number>`count(*) filter (where ${ttsImportItems.status} = 'succeeded')::int`,
        rejected: sql<number>`count(*) filter (where ${ttsImportItems.outcome} = 'rejected')::int`,
        failed: sql<number>`count(*) filter (where ${ttsImportItems.outcome} = 'failed')::int`,
      })
      .from(ttsImportItems)
      .where(eq(ttsImportItems.ttsImportJobId, claim.id))
    const [settled] = await db
      .update(ttsImportJobs)
      .set({
        status: 'succeeded',
        lastError: null,
        itemCount: counts?.total ?? 0,
        succeededCount: counts?.succeeded ?? 0,
        rejectedCount: counts?.rejected ?? 0,
        failedCount: counts?.failed ?? 0,
        completedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        updatedAt: new Date(),
      })
      .where(claimFilter(claim))
      .returning({ id: ttsImportJobs.id })
    if (!settled) throw new ImportClaimLost('配音包导入任务租约已失效')
    try {
      await importTransferStorage(storage).delete(claim.objectKey)
      await db
        .update(ttsImportJobs)
        .set({ objectPurgedAt: new Date() })
        .where(eq(ttsImportJobs.id, claim.id))
    } catch {
      await db
        .update(ttsImportJobs)
        .set({ lastError: '导入完成；临时上传包等待清理' })
        .where(eq(ttsImportJobs.id, claim.id))
    }
    return { status: 'succeeded', ttsImportJobId: claim.id }
  } catch (error) {
    if (input.signal?.aborted && error === input.signal.reason) return await yieldImportJob(claim)
    const status = await finishPackageFailure({ claim, error })
    return { status: status === 'pending' ? 'retrying' : 'failed', ttsImportJobId: claim.id }
  } finally {
    stopLockRenewal()
    await archive?.close()
  }
}
