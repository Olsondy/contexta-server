import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  audioAssets,
  revisionAudioBindings,
  ttsBulkExportItems,
  ttsBulkExportJobs,
  wordRevisions,
  words,
} from '@/db/schema'
import {
  JOB_LOCK_STALE_MS,
  startJobLockRenewal,
  WORKER_LOST_EXHAUSTED_MESSAGE,
} from '@/lib/job-lock-renewal'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  type TtsAccentRequirement,
  ttsAccentRequirementSchema,
  ttsContentSlotKeySchema,
} from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { escapeLike, normalizeLemma } from '@/modules/content/word-rules'
import {
  assertObjectStorageWritable,
  getObjectStorageProvider,
  getResourceStorageProvider,
  ObjectStorageError,
  type ObjectStorageProvider,
  type StoredObject,
  sha256Bytes,
} from '@/modules/object-storage'
import { britishPronunciationExpected } from '@/modules/system-parameters/service'
import { expectedTtsCapability } from './batch-audio-selection'
import { loadQuestionContextRevisions } from './delivery-readiness'
import {
  assignTtsExportAudioFiles,
  buildTtsExportZip,
  legacyTtsExportPackageSchemaVersion,
  TTS_BULK_EXPORT_MAX_REVISIONS,
  TTS_EXPORT_MANIFEST_MAX_ITEMS,
  TTS_SYNC_EXPORT_MAX_REVISIONS,
  type TtsBulkExportScope,
  type TtsExportManifestRow,
  type TtsExportManifestVersion,
  ttsBulkExportScopeSchema,
  ttsBulkExportScopeSnapshotSchema,
  ttsExportPackageSchemaVersion,
  ttsWordExportPackageSchemaVersion,
} from './export-contracts'
import { extractTtsSourceInputs } from './source-inputs'
import { ensureTtsStorageWritable } from './storage-write-policy'
import {
  loadCurrentPronunciations,
  pronunciationAccent,
  pronunciationReading,
  pronunciationSlot,
} from './word-pronunciation'

const selectedExportInputSchema = z.strictObject({
  revisionIds: z.array(z.uuid()).min(1).max(TTS_SYNC_EXPORT_MAX_REVISIONS),
})

function signingSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret || secret.length < 32) {
    throw new ContentServiceError('TTS 导出签名配置不可用', 'INVALID_STATE')
  }
  return secret
}

function assertExportPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权导出内容音频', 'INSUFFICIENT_PERMISSION')
  }
}

function assertExportReadPermission(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容音频导出', 'INSUFFICIENT_PERMISSION')
  }
}

type PreparedExportRow = {
  id: string
  wordRevisionId: string
  wordId: string
  position: number
  word: string
  revisionNumber: number
  contentType: TtsExportManifestRow['contentType']
  slotInstanceKey: string
  contentRef: string | null
  accent: TtsAccentRequirement
  sourceText: string
  sourceTextHash: string
  capabilitySource: 'approved_scheme' | 'active_agent_fallback'
  phonetic: string | null
  audioFile: string
}

function toManifestRow(
  row: PreparedExportRow,
  version: TtsExportManifestVersion,
): TtsExportManifestRow {
  return {
    itemId: row.id,
    ...(row.audioFile.split('/')[2] === 'pron'
      ? {
          wordId: row.wordId,
          ...(version === ttsExportPackageSchemaVersion ? { phonetic: row.phonetic } : {}),
        }
      : { revisionId: row.wordRevisionId, revisionNumber: row.revisionNumber }),
    word: row.word,
    contentType: row.contentType,
    slotInstanceKey: row.slotInstanceKey,
    language: 'en',
    accent: row.accent,
    contentRef: row.contentRef,
    sourceTextHash: row.sourceTextHash,
    text: row.sourceText,
    audioFile: row.audioFile,
  }
}

async function prepareExportRows(
  revisionIds: readonly string[],
  tx: DbTransaction,
): Promise<{ rows: PreparedExportRow[]; fallbackItemCount: number }> {
  const existing = await tx
    .select({
      id: wordRevisions.id,
      revisionNumber: wordRevisions.revisionNumber,
      wordId: wordRevisions.wordId,
    })
    .from(wordRevisions)
    .where(inArray(wordRevisions.id, [...revisionIds]))
  if (existing.length !== revisionIds.length) {
    throw new ContentServiceError('部分内容版本不存在', 'NOT_FOUND')
  }
  const revisionNumberById = new Map(existing.map((row) => [row.id, row.revisionNumber]))
  // Slots whose current audio still matches the text are left out, so an incremental export
  // never asks for audio that already exists.
  const bindings = await tx
    .select({
      revisionId: revisionAudioBindings.wordRevisionId,
      slotInstanceKey: revisionAudioBindings.slotInstanceKey,
      sourceTextHash: revisionAudioBindings.sourceTextHash,
      status: revisionAudioBindings.status,
    })
    .from(revisionAudioBindings)
    .innerJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
    .where(
      and(
        inArray(revisionAudioBindings.wordRevisionId, [...revisionIds]),
        inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
        eq(revisionAudioBindings.status, 'active'),
        isNull(audioAssets.objectDeletedAt),
      ),
    )
  const currentAudio = new Set(
    bindings
      .filter((binding) => binding.status === 'active')
      .map(
        (binding) => `${binding.revisionId}:${binding.slotInstanceKey}:${binding.sourceTextHash}`,
      ),
  )

  const pronunciation = await loadCurrentPronunciations(
    [...new Set(existing.map(({ wordId }) => wordId))],
    tx,
  )
  const currentPronunciation = new Set(
    pronunciation
      .filter(({ binding, asset }) => binding.status === 'active' && !asset.objectDeletedAt)
      .map(
        ({ binding }) =>
          `${binding.wordId}:${pronunciationSlot(binding.accent)}:${binding.readingKey}:${binding.sourceTextHash}`,
      ),
  )
  const seen = new Set<string>()
  const [british, questionContexts] = await Promise.all([
    britishPronunciationExpected(tx),
    loadQuestionContextRevisions(revisionIds, tx),
  ])
  const slots: Array<
    Omit<PreparedExportRow, 'position' | 'audioFile'> & { revisionId: string; wordLevel: boolean }
  > = []
  for (const revisionId of [...revisionIds].sort()) {
    const content = await loadRevisionContentPackage(revisionId, tx)
    if (!content) {
      throw new ContentServiceError('内容版本尚未生成完整文本，不能导出音频', 'INVALID_STATE')
    }
    const pronunciation = content.packageValue.modules.find(
      ({ moduleType }) => moduleType === 'pronunciation',
    )
    for (const source of extractTtsSourceInputs({
      capability: expectedTtsCapability({
        british,
        questionContext: questionContexts.has(revisionId),
      }),
      packageValue: content.packageValue,
      lemma: content.revision.lemma,
    })) {
      const accent = pronunciationAccent(source.slotKey)
      const reading = accent ? pronunciationReading(pronunciation?.payload, accent) : null
      const wordLevel = Boolean(accent)
      const wordId = content.revision.wordId
      const key = reading
        ? `${wordId}:${source.slotInstanceKey}:${reading.readingKey}:${source.sourceTextHash}`
        : `${revisionId}:${source.slotInstanceKey}:${source.sourceTextHash}`
      if (seen.has(key) || (wordLevel ? currentPronunciation : currentAudio).has(key)) continue
      seen.add(key)
      slots.push({
        id: randomUUID(),
        revisionId,
        wordRevisionId: revisionId,
        wordId,
        wordLevel,
        word: content.revision.lemma,
        revisionNumber: revisionNumberById.get(revisionId) ?? 0,
        contentType: source.slotKey,
        slotInstanceKey: source.slotInstanceKey,
        contentRef: source.contentRef,
        accent: source.accent,
        sourceText: source.sourceText,
        sourceTextHash: source.sourceTextHash,
        phonetic: reading?.phonetic ?? null,
        capabilitySource: 'active_agent_fallback',
      })
    }
  }
  if (slots.length === 0) {
    throw new ContentServiceError('所选内容没有缺失或过期的音频', 'INVALID_STATE')
  }
  const rows: PreparedExportRow[] = assignTtsExportAudioFiles(slots).map(
    ({ revisionId: _revisionId, wordLevel: _wordLevel, ...slot }, index) => ({
      ...slot,
      position: index + 1,
    }),
  )
  if (rows.length > TTS_EXPORT_MANIFEST_MAX_ITEMS) {
    throw new ContentServiceError('可导出的音频项目数量超出范围', 'INVALID_STATE')
  }
  return {
    rows,
    fallbackItemCount: rows.filter((row) => row.capabilitySource === 'active_agent_fallback')
      .length,
  }
}

export type TtsSelectedExportPackage = {
  bytes: Uint8Array
  fileName: string
  revisionCount: number
  itemCount: number
}

export async function buildSelectedTtsExportPackage(
  rawInput: unknown,
  actor: ContentActor,
): Promise<TtsSelectedExportPackage> {
  assertExportPermission(actor)
  const parsed = selectedExportInputSchema.safeParse(rawInput)
  if (!parsed.success || new Set(parsed.data.revisionIds).size !== parsed.data.revisionIds.length) {
    throw new ContentServiceError('请选择 1–100 个不重复的内容版本', 'VALIDATION_FAILED')
  }
  const secret = signingSecret()
  const packageId = randomUUID()
  const prepared = await db.transaction(async (tx) => {
    const result = await prepareExportRows(parsed.data.revisionIds, tx)
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.tts_exported_sync',
        targetType: 'tts_export_package',
        targetId: packageId,
        metadata: {
          revisionCount: parsed.data.revisionIds.length,
          itemCount: result.rows.length,
          fallbackItemCount: result.fallbackItemCount,
        },
      },
      tx,
    )
    return result
  })
  return {
    bytes: buildTtsExportZip(
      prepared.rows.map((row) => toManifestRow(row, ttsExportPackageSchemaVersion)),
      secret,
      ttsExportPackageSchemaVersion,
    ),
    fileName: `contexta-tts-selected-${packageId}.zip`,
    revisionCount: parsed.data.revisionIds.length,
    itemCount: prepared.rows.length,
  }
}

function archivedCondition(scope: TtsBulkExportScope) {
  if (scope.archived === 'archived') return isNotNull(words.archivedAt)
  if (scope.archived === 'all') return undefined
  return isNull(words.archivedAt)
}

async function resolveBulkRevisionIds(scope: TtsBulkExportScope): Promise<string[]> {
  const latestRevision = db
    .selectDistinctOn([wordRevisions.wordId, wordRevisions.purposeId, wordRevisions.themeId], {
      wordId: wordRevisions.wordId,
      revisionId: wordRevisions.id,
      contentHash: wordRevisions.contentHash,
      themeId: wordRevisions.themeId,
    })
    .from(wordRevisions)
    .where(
      and(
        scope.purposeId ? eq(wordRevisions.purposeId, scope.purposeId) : undefined,
        scope.themeId ? eq(wordRevisions.themeId, scope.themeId) : undefined,
      ),
    )
    .orderBy(
      wordRevisions.wordId,
      wordRevisions.purposeId,
      wordRevisions.themeId,
      desc(wordRevisions.revisionNumber),
    )
    .as('latest_tts_bulk_export_revision')
  const rows = await db
    .select({ revisionId: latestRevision.revisionId })
    .from(words)
    .innerJoin(latestRevision, eq(latestRevision.wordId, words.id))
    .where(
      and(
        scope.query
          ? or(
              ilike(words.lemma, `%${escapeLike(scope.query)}%`),
              ilike(words.normalizedLemma, `%${escapeLike(normalizeLemma(scope.query))}%`),
            )
          : undefined,
        archivedCondition(scope),
        isNotNull(latestRevision.contentHash),
      ),
    )
    .orderBy(asc(words.id))
    .limit(TTS_BULK_EXPORT_MAX_REVISIONS + 1)
  if (rows.length === 0) {
    throw new ContentServiceError('当前筛选结果没有可导出的内容版本', 'INVALID_STATE')
  }
  if (rows.length > TTS_BULK_EXPORT_MAX_REVISIONS) {
    throw new ContentServiceError(
      '批量导出最多处理 10000 个内容版本，请缩小筛选范围',
      'VALIDATION_FAILED',
    )
  }
  return rows.map((row) => row.revisionId)
}

export async function createTtsBulkExportJob(
  rawScope: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<{ jobId: string }> {
  assertExportPermission(actor)
  const parsed = ttsBulkExportScopeSchema.safeParse(rawScope)
  if (!parsed.success) throw new ContentServiceError('批量导出范围无效', 'VALIDATION_FAILED')
  storage ??= await getResourceStorageProvider('content')
  await ensureTtsStorageWritable(storage)
  return db.transaction(async (tx) => {
    const [job] = await tx
      .insert(ttsBulkExportJobs)
      .values({
        schemaVersion: ttsExportPackageSchemaVersion,
        scopeSnapshot: parsed.data,
        requestedByAdminUserId: actor.adminUserId,
      })
      .returning({ id: ttsBulkExportJobs.id })
    if (!job) throw new ContentServiceError('创建批量导出任务失败', 'INVALID_STATE')
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.tts_bulk_export_requested',
        targetType: 'tts_bulk_export_job',
        targetId: job.id,
        metadata: { scope: parsed.data },
      },
      tx,
    )
    return { jobId: job.id }
  })
}

type ClaimedBulkExportJob = {
  id: string
  workerId: string
  attempt: number
  maxAttempts: number
  requestedByAdminUserId: string
  scope: TtsBulkExportScope
  version: TtsExportManifestVersion
}

async function claimNextBulkExportJob(
  workerId: string,
  now: Date,
): Promise<ClaimedBulkExportJob | null> {
  return db.transaction(async (tx) => {
    // An abandoned job without attempts left can never be reclaimed; settle it as failed.
    await tx
      .update(ttsBulkExportJobs)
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
          eq(ttsBulkExportJobs.status, 'running'),
          lte(ttsBulkExportJobs.lockedAt, new Date(now.getTime() - JOB_LOCK_STALE_MS)),
          sql`${ttsBulkExportJobs.attempts} >= ${ttsBulkExportJobs.maxAttempts}`,
        ),
      )
    const [job] = await tx
      .select()
      .from(ttsBulkExportJobs)
      .where(
        and(
          or(
            and(eq(ttsBulkExportJobs.status, 'pending'), lte(ttsBulkExportJobs.availableAt, now)),
            and(
              eq(ttsBulkExportJobs.status, 'running'),
              lte(ttsBulkExportJobs.lockedAt, new Date(now.getTime() - JOB_LOCK_STALE_MS)),
            ),
          ),
          sql`${ttsBulkExportJobs.attempts} < ${ttsBulkExportJobs.maxAttempts}`,
        ),
      )
      .orderBy(asc(ttsBulkExportJobs.availableAt), asc(ttsBulkExportJobs.createdAt))
      .limit(1)
      .for('update', { skipLocked: true })
    if (!job) return null
    const scope = ttsBulkExportScopeSnapshotSchema.parse(job.scopeSnapshot)
    const attempt = job.attempts + 1
    await tx
      .update(ttsBulkExportJobs)
      .set({
        status: 'running',
        attempts: attempt,
        lockedBy: workerId,
        lockedAt: now,
        startedAt: job.startedAt ?? now,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(ttsBulkExportJobs.id, job.id))
    return {
      id: job.id,
      workerId,
      attempt,
      maxAttempts: job.maxAttempts,
      requestedByAdminUserId: job.requestedByAdminUserId,
      scope,
      version:
        job.schemaVersion === legacyTtsExportPackageSchemaVersion
          ? legacyTtsExportPackageSchemaVersion
          : job.schemaVersion === ttsWordExportPackageSchemaVersion
            ? ttsWordExportPackageSchemaVersion
            : ttsExportPackageSchemaVersion,
    }
  })
}

async function renewBulkExportLock(claim: ClaimedBulkExportJob): Promise<boolean> {
  const now = new Date()
  const renewed = await db
    .update(ttsBulkExportJobs)
    .set({ lockedAt: now, updatedAt: now })
    .where(
      and(
        eq(ttsBulkExportJobs.id, claim.id),
        eq(ttsBulkExportJobs.status, 'running'),
        eq(ttsBulkExportJobs.lockedBy, claim.workerId),
        eq(ttsBulkExportJobs.attempts, claim.attempt),
      ),
    )
    .returning({ id: ttsBulkExportJobs.id })
  return renewed.length === 1
}

async function loadOrPrepareBulkRows(claim: ClaimedBulkExportJob): Promise<PreparedExportRow[]> {
  const existing = await db
    .select({ row: ttsBulkExportItems, wordId: wordRevisions.wordId })
    .from(ttsBulkExportItems)
    .innerJoin(wordRevisions, eq(wordRevisions.id, ttsBulkExportItems.wordRevisionId))
    .where(eq(ttsBulkExportItems.ttsBulkExportJobId, claim.id))
    .orderBy(asc(ttsBulkExportItems.position))
  if (existing.length > 0) {
    return existing.map(({ row, wordId }) => ({
      ...row,
      wordId,
      contentType: ttsContentSlotKeySchema.parse(row.contentType),
      accent: ttsAccentRequirementSchema.parse(row.accent),
      capabilitySource:
        row.capabilitySource === 'active_agent_fallback'
          ? 'active_agent_fallback'
          : 'approved_scheme',
    }))
  }
  const revisionIds = await resolveBulkRevisionIds(claim.scope)
  return db.transaction(async (tx) => {
    const prepared = await prepareExportRows(revisionIds, tx)
    claim.version = ttsExportPackageSchemaVersion
    for (let offset = 0; offset < prepared.rows.length; offset += 500) {
      await tx.insert(ttsBulkExportItems).values(
        prepared.rows.slice(offset, offset + 500).map(({ wordId: _wordId, ...row }) => ({
          ...row,
          ttsBulkExportJobId: claim.id,
        })),
      )
    }
    await tx
      .update(ttsBulkExportJobs)
      .set({
        schemaVersion: claim.version,
        revisionCount: revisionIds.length,
        itemCount: prepared.rows.length,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ttsBulkExportJobs.id, claim.id),
          eq(ttsBulkExportJobs.lockedBy, claim.workerId),
          eq(ttsBulkExportJobs.attempts, claim.attempt),
        ),
      )
    return prepared.rows
  })
}

async function storeBulkArchive(
  claim: ClaimedBulkExportJob,
  bytes: Uint8Array,
  storage: ObjectStorageProvider,
): Promise<StoredObject> {
  const objectKey = `tts/bulk-exports/${claim.id}.zip`
  try {
    return await storage.putImmutable({
      bucketRole: 'transfer',
      objectKey,
      bytes,
      mimeType: 'application/zip',
    })
  } catch (error) {
    if (!(error instanceof ObjectStorageError) || error.category !== 'conflict') throw error
    const metadata = await storage.getMetadata({ bucketRole: 'transfer', objectKey })
    const sha256 = sha256Bytes(bytes)
    if (
      metadata.sha256 !== sha256 ||
      metadata.byteSize !== bytes.byteLength ||
      metadata.mimeType !== 'application/zip'
    ) {
      throw error
    }
    return metadata
  }
}

async function finishBulkExportFailure(
  claim: ClaimedBulkExportJob,
  error: unknown,
): Promise<'pending' | 'failed'> {
  const retryable = error instanceof ObjectStorageError && error.retryable
  const retry = retryable && claim.attempt < claim.maxAttempts
  const now = new Date()
  await db
    .update(ttsBulkExportJobs)
    .set({
      status: retry ? 'pending' : 'failed',
      availableAt: retry
        ? new Date(now.getTime() + Math.min(60_000, 2 ** claim.attempt * 1_000))
        : undefined,
      lastError:
        error instanceof ContentServiceError
          ? error.message
          : error instanceof ObjectStorageError
            ? `对象存储失败：${error.category}`
            : '批量导出包生成失败',
      completedAt: retry ? null : now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(ttsBulkExportJobs.id, claim.id),
        eq(ttsBulkExportJobs.lockedBy, claim.workerId),
        eq(ttsBulkExportJobs.attempts, claim.attempt),
      ),
    )
  return retry ? 'pending' : 'failed'
}

export async function processNextTtsBulkExportJob(input: {
  workerId: string
  storage?: ObjectStorageProvider
  now?: Date
}): Promise<{ status: 'idle' | 'retrying' | 'succeeded' | 'failed'; jobId?: string }> {
  const storage = input.storage ?? (await getResourceStorageProvider('content'))
  try {
    await assertObjectStorageWritable(storage)
  } catch {
    return { status: 'idle' }
  }
  const claim = await claimNextBulkExportJob(input.workerId, input.now ?? new Date())
  if (!claim) return { status: 'idle' }
  const stopLockRenewal = startJobLockRenewal({
    renew: () => renewBulkExportLock(claim),
    context: { ttsBulkExportJobId: claim.id, workerId: claim.workerId },
  })
  try {
    const rows = await loadOrPrepareBulkRows(claim)
    const bytes = buildTtsExportZip(
      rows.map((row) => toManifestRow(row, claim.version)),
      signingSecret(),
      claim.version,
    )
    const stored = await storeBulkArchive(claim, bytes, storage)
    const now = new Date()
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(ttsBulkExportJobs)
        .set({
          status: 'succeeded',
          storageBackend: stored.storageBackend,
          bucketRole: stored.bucketRole,
          objectKey: stored.objectKey,
          sha256: stored.sha256,
          mimeType: stored.mimeType,
          byteSize: stored.byteSize,
          completedAt: now,
          lockedAt: null,
          lockedBy: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(ttsBulkExportJobs.id, claim.id),
            eq(ttsBulkExportJobs.lockedBy, claim.workerId),
            eq(ttsBulkExportJobs.attempts, claim.attempt),
          ),
        )
        .returning({ id: ttsBulkExportJobs.id })
      if (!updated) throw new Error('TTS 批量导出任务租约已经失效')
      await appendAuditLog(
        { adminUserId: claim.requestedByAdminUserId },
        {
          action: 'word_revision.tts_bulk_exported',
          targetType: 'tts_bulk_export_job',
          targetId: claim.id,
          metadata: {
            itemCount: rows.length,
            storageBackend: stored.storageBackend,
            objectKey: stored.objectKey,
            sha256: stored.sha256,
          },
        },
        tx,
      )
    })
    return { status: 'succeeded', jobId: claim.id }
  } catch (error) {
    const status = await finishBulkExportFailure(claim, error)
    return { status: status === 'pending' ? 'retrying' : 'failed', jobId: claim.id }
  } finally {
    stopLockRenewal()
  }
}

export type AdminTtsBulkExportJob = {
  jobId: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  revisionCount: number
  itemCount: number
  lastError: string | null
  createdAt: Date
  completedAt: Date | null
  downloadPath: string | null
}

export async function listRecentTtsBulkExportJobs(
  actor: ContentActor,
  limit = 5,
): Promise<AdminTtsBulkExportJob[]> {
  assertExportReadPermission(actor)
  const safeLimit = z.number().int().min(1).max(20).parse(limit)
  const rows = await db
    .select({
      jobId: ttsBulkExportJobs.id,
      status: ttsBulkExportJobs.status,
      revisionCount: ttsBulkExportJobs.revisionCount,
      itemCount: ttsBulkExportJobs.itemCount,
      lastError: ttsBulkExportJobs.lastError,
      createdAt: ttsBulkExportJobs.createdAt,
      completedAt: ttsBulkExportJobs.completedAt,
    })
    .from(ttsBulkExportJobs)
    .orderBy(desc(ttsBulkExportJobs.createdAt))
    .limit(safeLimit)
  return rows.map((row) => ({
    ...row,
    downloadPath:
      row.status === 'succeeded' ? `/dashboard/tts-bulk-exports/${row.jobId}/download` : null,
  }))
}

export type TtsBulkExportPackageDownload =
  | { kind: 'inline'; bytes: Uint8Array; fileName: string }
  | { kind: 'redirect'; url: string; expiresAt: Date }

export async function getTtsBulkExportPackageDownload(
  rawJobId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<TtsBulkExportPackageDownload> {
  assertExportPermission(actor)
  const jobId = z.uuid().safeParse(rawJobId)
  if (!jobId.success) throw new ContentServiceError('导出任务标识格式不正确', 'VALIDATION_FAILED')
  const [job] = await db
    .select({
      id: ttsBulkExportJobs.id,
      status: ttsBulkExportJobs.status,
      storageBackend: ttsBulkExportJobs.storageBackend,
      bucketRole: ttsBulkExportJobs.bucketRole,
      objectKey: ttsBulkExportJobs.objectKey,
      sha256: ttsBulkExportJobs.sha256,
      mimeType: ttsBulkExportJobs.mimeType,
      byteSize: ttsBulkExportJobs.byteSize,
      objectPurgedAt: ttsBulkExportJobs.objectPurgedAt,
    })
    .from(ttsBulkExportJobs)
    .where(eq(ttsBulkExportJobs.id, jobId.data))
    .limit(1)
  if (!job) throw new ContentServiceError('TTS 批量导出任务不存在', 'NOT_FOUND')
  if (job.status !== 'succeeded') {
    throw new ContentServiceError('TTS 批量导出包尚未准备完成', 'INVALID_STATE')
  }
  if (job.objectPurgedAt || !job.objectKey || !job.sha256 || !job.byteSize || !job.storageBackend) {
    throw new ContentServiceError('TTS 批量导出包已过期，请重新导出', 'NOT_FOUND')
  }
  storage ??= getObjectStorageProvider(job.storageBackend)
  if (
    job.storageBackend !== storage.adapterKey ||
    job.bucketRole !== 'transfer' ||
    job.mimeType !== 'application/zip'
  ) {
    throw new ContentServiceError('当前对象存储不能读取该导出包', 'INVALID_STATE')
  }
  if (storage.adapterKey === 'fake') {
    const object = await storage.getObject({
      bucketRole: 'transfer',
      objectKey: job.objectKey,
      expectedSha256: job.sha256,
    })
    return {
      kind: 'inline',
      bytes: object.bytes,
      fileName: `contexta-tts-bulk-${job.id}.zip`,
    }
  }
  const metadata = await storage.getMetadata({ bucketRole: 'transfer', objectKey: job.objectKey })
  if (
    metadata.sha256 !== job.sha256 ||
    metadata.byteSize !== job.byteSize ||
    metadata.mimeType !== job.mimeType
  ) {
    throw new ContentServiceError('TTS 批量导出包完整性校验失败', 'INVALID_STATE')
  }
  const access = await storage.presignGet({ bucketRole: 'transfer', objectKey: job.objectKey })
  return { kind: 'redirect', ...access }
}
