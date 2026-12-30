import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  audioAssets,
  revisionAudioBindings,
  ttsBulkExportItems,
  ttsBulkExportJobs,
  ttsBulkExportPackages,
  wordRevisions,
} from '@/db/schema'
import {
  JOB_LOCK_STALE_MS,
  startJobLockRenewal,
  WORKER_LOST_EXHAUSTED_MESSAGE,
} from '@/lib/job-lock-renewal'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  ttsAccentRequirementSchema,
  ttsContentSlotKeySchema,
} from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { listWordAudioPackageScope } from '@/modules/content/service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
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
import {
  materializePackageRows,
  type PackageExportRow,
  planAudioPackage,
} from './audio-package-plan'
import {
  AUDIO_PACKAGE_DIRECT_LIMIT,
  type AudioPackageScopeSnapshot,
  audioPackageRequestSchema,
  audioPackageScopeSchema,
  audioPackageScopeSnapshotSchema,
  splitAudioPackageRows,
} from './audio-package-scope'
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
  TtsExportManifestLimitError,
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
    throw new ContentServiceError('待配音文本签名配置不可用', 'INVALID_STATE')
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

type PreparedExportRow = PackageExportRow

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

export async function summarizeAudioPackageExport(rawScope: unknown, actor: ContentActor) {
  assertExportPermission(actor)
  const scope = audioPackageScopeSchema.safeParse(rawScope)
  if (!scope.success)
    throw new ContentServiceError('配音包的导出范围无效，请检查筛选条件。', 'VALIDATION_FAILED')
  return (await planAudioPackage(scope.data, db)).overview
}

export async function requestAudioPackageExport(
  rawInput: unknown,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
) {
  assertExportPermission(actor)
  const parsed = audioPackageRequestSchema.safeParse(rawInput)
  if (!parsed.success)
    throw new ContentServiceError('请检查导出范围和所选音频种类。', 'VALIDATION_FAILED')
  const { scope, kinds } = parsed.data
  return db.transaction(
    async (tx) => {
      const { positions, overview } = await planAudioPackage(scope, tx)
      const count = kinds.reduce((sum, kind) => sum + overview.counts[kind], 0)
      if (!count)
        throw new ContentServiceError(
          overview.archivedOnly ? '已归档词条不参与导出' : '所选种类已没有待配音的文本。',
          'INVALID_STATE',
        )
      if (count > AUDIO_PACKAGE_DIRECT_LIMIT) {
        await ensureTtsStorageWritable(storage ?? (await getResourceStorageProvider('content', tx)))
        const [job] = await tx
          .insert(ttsBulkExportJobs)
          .values({
            requestedByAdminUserId: actor.adminUserId,
            scopeSnapshot: { mode: 'audio_package', scope, kinds },
          })
          .returning({ id: ttsBulkExportJobs.id })
        if (!job) throw new Error('Could not register the audio package export')
        await appendAuditLog(
          actor,
          {
            action: 'word_revision.tts_bulk_export_requested',
            targetType: 'tts_bulk_export_job',
            targetId: job.id,
            metadata: { scope, kinds },
          },
          tx,
        )
        return { kind: 'background' as const, jobId: job.id }
      }
      const rows = await materializePackageRows(positions, kinds, tx)
      const id = randomUUID()
      const revisionCount = new Set(rows.map((row) => row.wordRevisionId)).size
      const bytes = buildTtsExportZip(
        rows.map((row) => toManifestRow(row, ttsExportPackageSchemaVersion)),
        signingSecret(),
        ttsExportPackageSchemaVersion,
      )
      await appendAuditLog(
        actor,
        {
          action: 'word_revision.tts_exported_sync',
          targetType: 'tts_export_package',
          targetId: id,
          metadata: { scope, kinds, revisionCount, itemCount: rows.length },
        },
        tx,
      )
      return {
        kind: 'download' as const,
        fileName: `contexta-audio-${id}.zip`,
        bytes,
        revisionCount,
        itemCount: rows.length,
      }
    },
    { isolationLevel: 'repeatable read' },
  )
}

async function resolveBulkRevisionIds(
  scope: TtsBulkExportScope,
  handle: DbTransaction,
): Promise<string[]> {
  const { revisions: rows } = await listWordAudioPackageScope(scope, handle)
  if (rows.length === 0) {
    throw new ContentServiceError('当前筛选结果没有可导出的内容版本', 'INVALID_STATE')
  }
  if (rows.length > TTS_BULK_EXPORT_MAX_REVISIONS) {
    throw new ContentServiceError(
      '批量导出最多处理 10000 个内容版本，请缩小筛选范围',
      'VALIDATION_FAILED',
    )
  }
  return rows.map((row) => row.id)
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
  scope: TtsBulkExportScope | AudioPackageScopeSnapshot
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
    const scope = z
      .union([audioPackageScopeSnapshotSchema, ttsBulkExportScopeSnapshotSchema])
      .parse(job.scopeSnapshot)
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
  const scope = claim.scope
  return db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: ttsBulkExportJobs.id })
      .from(ttsBulkExportJobs)
      .where(bulkClaimFilter(claim))
      .for('update')
    if (!owned) throw new Error('配音包导出任务租约已失效')
    const rows =
      'mode' in scope
        ? await materializePackageRows(
            (await planAudioPackage(scope.scope, tx)).positions,
            scope.kinds,
            tx,
          )
        : (await prepareExportRows(await resolveBulkRevisionIds(scope, tx), tx)).rows
    claim.version = ttsExportPackageSchemaVersion
    for (let offset = 0; offset < rows.length; offset += 500) {
      await tx.insert(ttsBulkExportItems).values(
        rows.slice(offset, offset + 500).map(({ wordId: _wordId, ...row }) => ({
          ...row,
          ttsBulkExportJobId: claim.id,
        })),
      )
    }
    await tx
      .update(ttsBulkExportJobs)
      .set({
        schemaVersion: claim.version,
        revisionCount: new Set(rows.map(({ wordRevisionId }) => wordRevisionId)).size,
        itemCount: rows.length,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ttsBulkExportJobs.id, claim.id),
          eq(ttsBulkExportJobs.lockedBy, claim.workerId),
          eq(ttsBulkExportJobs.attempts, claim.attempt),
        ),
      )
    return rows
  })
}

function bulkClaimFilter(claim: ClaimedBulkExportJob) {
  return and(
    eq(ttsBulkExportJobs.id, claim.id),
    eq(ttsBulkExportJobs.status, 'running'),
    eq(ttsBulkExportJobs.lockedBy, claim.workerId),
    eq(ttsBulkExportJobs.attempts, claim.attempt),
  )
}

function bulkObjectKey(jobId: string, number?: number) {
  return number ? `tts/bulk-exports/${jobId}/${number}.zip` : `tts/bulk-exports/${jobId}.zip`
}

function* packageArchives(
  rows: PreparedExportRow[],
  version: TtsExportManifestVersion,
): Generator<{ rows: PreparedExportRow[]; bytes: Uint8Array }> {
  let bytes: Uint8Array
  try {
    bytes = buildTtsExportZip(
      rows.map((row) => toManifestRow(row, version)),
      signingSecret(),
      version,
    )
  } catch (error) {
    if (!(error instanceof TtsExportManifestLimitError) || rows.length < 2) throw error
    const midpoint = Math.floor(rows.length / 2)
    const nextGroup = rows.findIndex(
      (row, index) => index >= midpoint && rows[index - 1]?.wordRevisionId !== row.wordRevisionId,
    )
    let previousGroup = midpoint - 1
    while (
      previousGroup > 0 &&
      rows[previousGroup - 1]?.wordRevisionId === rows[previousGroup]?.wordRevisionId
    )
      previousGroup--
    const split = nextGroup > 0 ? nextGroup : previousGroup > 0 ? previousGroup : midpoint
    yield* packageArchives(rows.slice(0, split), version)
    yield* packageArchives(rows.slice(split), version)
    return
  }
  yield { rows, bytes }
}

async function storeBulkPackages(
  claim: ClaimedBulkExportJob,
  rows: PreparedExportRow[],
  storage: ObjectStorageProvider,
) {
  let number = 0
  for (const split of splitAudioPackageRows(rows)) {
    for (const archive of packageArchives(split, claim.version)) {
      number++
      const facts = {
        jobId: claim.id,
        number,
        storageBackend: storage.adapterKey,
        objectKey: bulkObjectKey(claim.id, number),
        sha256: sha256Bytes(archive.bytes),
        byteSize: archive.bytes.byteLength,
        revisionCount: new Set(archive.rows.map(({ wordRevisionId }) => wordRevisionId)).size,
        itemCount: archive.rows.length,
      }
      // Record each deterministic object first, so a partially stored job can be cleaned up.
      await db.transaction(async (tx) => {
        const [owned] = await tx
          .select({ id: ttsBulkExportJobs.id })
          .from(ttsBulkExportJobs)
          .where(bulkClaimFilter(claim))
          .for('update')
        if (!owned) throw new Error('配音包导出任务租约已失效')
        await tx.insert(ttsBulkExportPackages).values(facts).onConflictDoNothing()
        const [recorded] = await tx
          .select({
            sha256: ttsBulkExportPackages.sha256,
            storageBackend: ttsBulkExportPackages.storageBackend,
          })
          .from(ttsBulkExportPackages)
          .where(
            and(
              eq(ttsBulkExportPackages.jobId, claim.id),
              eq(ttsBulkExportPackages.number, number),
            ),
          )
        if (recorded?.sha256 !== facts.sha256 || recorded.storageBackend !== facts.storageBackend)
          throw new ContentServiceError('配音包记录与原任务不一致，请重新导出。', 'CONFLICT')
      })
      await storeBulkArchive(claim, archive.bytes, storage, number)
    }
  }
  return number
}

async function storeBulkArchive(
  claim: ClaimedBulkExportJob,
  bytes: Uint8Array,
  storage: ObjectStorageProvider,
  number?: number,
): Promise<StoredObject> {
  const objectKey = bulkObjectKey(claim.id, number)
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
  let storage = input.storage ?? (await getResourceStorageProvider('content'))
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
    const split = 'mode' in claim.scope
    if (split && claim.attempt > 1 && !input.storage) {
      const [first] = await db
        .select({ storageBackend: ttsBulkExportPackages.storageBackend })
        .from(ttsBulkExportPackages)
        .where(eq(ttsBulkExportPackages.jobId, claim.id))
        .orderBy(asc(ttsBulkExportPackages.number))
        .limit(1)
      if (first && first.storageBackend !== storage.adapterKey) {
        storage = getObjectStorageProvider(first.storageBackend)
        await assertObjectStorageWritable(storage)
      }
    }
    const packageCount = split ? await storeBulkPackages(claim, rows, storage) : 1
    const stored = split
      ? null
      : await storeBulkArchive(
          claim,
          buildTtsExportZip(
            rows.map((row) => toManifestRow(row, claim.version)),
            signingSecret(),
            claim.version,
          ),
          storage,
        )
    const now = new Date()
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(ttsBulkExportJobs)
        .set({
          status: 'succeeded',
          lastError: rows.length ? null : '已无待配音的文本',
          storageBackend: stored?.storageBackend,
          bucketRole: stored?.bucketRole,
          objectKey: stored?.objectKey,
          sha256: stored?.sha256,
          mimeType: stored?.mimeType,
          byteSize: stored?.byteSize,
          completedAt: now,
          lockedAt: null,
          lockedBy: null,
          updatedAt: now,
        })
        .where(bulkClaimFilter(claim))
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
            packageCount,
            storageBackend: storage.adapterKey,
            objectKey: stored?.objectKey,
            sha256: stored?.sha256,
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
  packages: Array<{ number: number; itemCount: number; downloadPath: string }>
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
      objectKey: ttsBulkExportJobs.objectKey,
      objectPurgedAt: ttsBulkExportJobs.objectPurgedAt,
    })
    .from(ttsBulkExportJobs)
    .orderBy(desc(ttsBulkExportJobs.createdAt))
    .limit(safeLimit)
  const packages = await db
    .select()
    .from(ttsBulkExportPackages)
    .where(
      and(
        inArray(
          ttsBulkExportPackages.jobId,
          rows.filter(({ status }) => status === 'succeeded').map(({ jobId }) => jobId),
        ),
        isNull(ttsBulkExportPackages.objectPurgedAt),
      ),
    )
    .orderBy(asc(ttsBulkExportPackages.number))
  return rows.map(({ objectKey, objectPurgedAt, ...row }) => {
    const path = `/dashboard/tts-bulk-exports/${row.jobId}/download`
    return {
      ...row,
      downloadPath: row.status === 'succeeded' && objectKey && !objectPurgedAt ? path : null,
      packages: packages
        .filter(({ jobId }) => jobId === row.jobId)
        .map(({ number, itemCount }) => ({
          number,
          itemCount,
          downloadPath: `${path}?package=${number}`,
        })),
    }
  })
}

export type TtsBulkExportPackageDownload =
  | { kind: 'inline'; bytes: Uint8Array; fileName: string }
  | { kind: 'redirect'; url: string; expiresAt: Date }

export async function getTtsBulkExportPackageDownload(
  rawJobId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
  rawNumber?: string,
): Promise<TtsBulkExportPackageDownload> {
  assertExportPermission(actor)
  const jobId = z.uuid().safeParse(rawJobId)
  if (!jobId.success) throw new ContentServiceError('导出任务标识格式不正确', 'VALIDATION_FAILED')
  const number =
    rawNumber === undefined
      ? undefined
      : z
          .string()
          .regex(/^[1-9][0-9]*$/u)
          .transform(Number)
          .pipe(z.number().int().max(2_147_483_647))
          .safeParse(rawNumber)
  if (number && !number.success)
    throw new ContentServiceError('配音包编号无效。', 'VALIDATION_FAILED')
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
  if (!job) throw new ContentServiceError('配音包导出任务不存在', 'NOT_FOUND')
  if (job.status !== 'succeeded') {
    throw new ContentServiceError('配音包尚未准备完成', 'INVALID_STATE')
  }
  const [part] = number?.success
    ? await db
        .select()
        .from(ttsBulkExportPackages)
        .where(
          and(
            eq(ttsBulkExportPackages.jobId, job.id),
            eq(ttsBulkExportPackages.number, number.data),
          ),
        )
    : []
  if (number && !part) throw new ContentServiceError('配音包不存在。', 'NOT_FOUND')
  const file = part ? { ...part, bucketRole: 'transfer', mimeType: 'application/zip' } : job
  if (
    file.objectPurgedAt ||
    !file.objectKey ||
    !file.sha256 ||
    !file.byteSize ||
    !file.storageBackend
  ) {
    throw new ContentServiceError('配音包已过期，请重新导出', 'NOT_FOUND')
  }
  storage ??= getObjectStorageProvider(file.storageBackend)
  if (
    file.storageBackend !== storage.adapterKey ||
    file.bucketRole !== 'transfer' ||
    file.mimeType !== 'application/zip'
  ) {
    throw new ContentServiceError('当前对象存储不能读取该导出包', 'INVALID_STATE')
  }
  if (storage.adapterKey === 'fake') {
    const object = await storage.getObject({
      bucketRole: 'transfer',
      objectKey: file.objectKey,
      expectedSha256: file.sha256,
    })
    return {
      kind: 'inline',
      bytes: object.bytes,
      fileName: `contexta-audio-${job.id}${part ? `-${part.number}` : ''}.zip`,
    }
  }
  const metadata = await storage.getMetadata({ bucketRole: 'transfer', objectKey: file.objectKey })
  if (
    metadata.sha256 !== file.sha256 ||
    metadata.byteSize !== file.byteSize ||
    metadata.mimeType !== file.mimeType
  ) {
    throw new ContentServiceError('配音包完整性校验失败', 'INVALID_STATE')
  }
  const access = await storage.presignGet({ bucketRole: 'transfer', objectKey: file.objectKey })
  return { kind: 'redirect', ...access }
}
