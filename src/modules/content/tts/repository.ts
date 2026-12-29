import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, max, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '@/db/client'
import {
  audioAssets,
  revisionAudioBindings,
  revisionContentModules,
  ttsJobItems,
  ttsJobs,
  ttsProviderCalls,
  wordRevisions,
} from '@/db/schema'
import { WORKER_LOST_EXHAUSTED_MESSAGE } from '@/lib/job-lock-renewal'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { pronunciationPayloadV1Schema } from '@/modules/content/generation/content-modules/pronunciation-v1'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { type TtsExecutionSnapshot, ttsExecutionSnapshotSchema } from './contracts'
import type { StoredAudioObject, TtsSynthesisResult } from './providers'
import { TTS_UNAVAILABLE_RETRY_MS, ttsRetryDelayMs } from './retry-policy'
import { extractTtsSourceInputs } from './source-inputs'
import {
  appendWordPronunciation,
  loadCurrentPronunciations,
  lockPronunciationWords,
  pronunciationAccent,
} from './word-pronunciation'

export type ClaimedTtsJobItem = {
  id: string
  revisionId: string | null
  wordId?: string | null
  capability?: RecipeTtsCapability
  slotKey: string
  slotInstanceKey: string
  contentRef: string | null
  sourceText: string
  phonetic?: string
  sourceTextHash: string
  language: 'en'
  accent: 'american' | 'british'
  voiceVersionId?: string | null
  capabilityHash: string
  bindingMode: 'fill_missing' | 'replace'
  expectedBindingVersion: number
}

export type ClaimedTtsJob = {
  jobId: string
  workerId: string
  attempt: number
  maxAttempts: number
  requestedByAdminUserId: string
  trigger: 'automatic' | 'manual' | 'external_import'
  execution: TtsExecutionSnapshot
  items: ClaimedTtsJobItem[]
}

export type TtsItemFailure = {
  code: string
  message: string
  retryable: boolean
  category?: string
}

/**
 * Settles running jobs whose lock expired after the last attempt: they can no longer be claimed,
 * and their unfinished items would keep blocking new jobs for the same audio slots.
 */
async function failExhaustedStaleTtsJobs(tx: DbTransaction, now: Date, staleBefore: Date) {
  const jobs = await tx
    .select({ id: ttsJobs.id })
    .from(ttsJobs)
    .where(
      and(
        eq(ttsJobs.status, 'running'),
        lte(ttsJobs.lockedAt, staleBefore),
        sql`${ttsJobs.attempts} >= ${ttsJobs.maxAttempts}`,
      ),
    )
    .for('update', { skipLocked: true })
  if (jobs.length === 0) return
  const jobIds = jobs.map((job) => job.id)
  await tx
    .update(ttsProviderCalls)
    .set({
      status: 'unknown',
      errorCategory: 'unknown',
      errorCode: 'PROVIDER_CALL_OUTCOME_UNKNOWN',
      errorMessage: '上次 Worker 中断，供应商调用结果无法确认',
      errorRetryable: false,
      completedAt: now,
    })
    .where(and(inArray(ttsProviderCalls.ttsJobId, jobIds), eq(ttsProviderCalls.status, 'running')))
  await tx
    .update(ttsJobItems)
    .set({
      status: 'failed',
      errorCode: 'WORKER_LOST',
      errorRetryable: false,
      lastError: `WORKER_LOST: ${WORKER_LOST_EXHAUSTED_MESSAGE}`,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        inArray(ttsJobItems.ttsJobId, jobIds),
        inArray(ttsJobItems.status, ['pending', 'running']),
      ),
    )
  await tx
    .update(ttsJobs)
    .set({
      status: 'failed',
      lastError: WORKER_LOST_EXHAUSTED_MESSAGE,
      completedAt: now,
      lockedAt: null,
      lockedBy: null,
      updatedAt: now,
    })
    .where(inArray(ttsJobs.id, jobIds))
}

async function loadWordPhonetics(tx: DbTransaction, itemIds: string[]) {
  const phonetics = new Map<string, string>()
  if (itemIds.length === 0) return phonetics

  // Older pronunciation items name a revision instead of its base word.
  const targetRevision = alias(wordRevisions, 'tts_phonetic_target_revision')
  const approved = eq(wordRevisions.status, 'approved')
  const rows = await tx
    .selectDistinctOn([ttsJobItems.id], {
      itemId: ttsJobItems.id,
      accent: ttsJobItems.accent,
      payload: revisionContentModules.payload,
    })
    .from(ttsJobItems)
    .leftJoin(targetRevision, eq(targetRevision.id, ttsJobItems.wordRevisionId))
    .innerJoin(
      wordRevisions,
      eq(wordRevisions.wordId, sql`coalesce(${ttsJobItems.wordId}, ${targetRevision.wordId})`),
    )
    .leftJoin(
      revisionContentModules,
      and(
        eq(revisionContentModules.wordRevisionId, wordRevisions.id),
        eq(revisionContentModules.moduleType, 'pronunciation'),
        eq(revisionContentModules.schemaVersion, 'pronunciation.v1'),
      ),
    )
    .where(
      and(inArray(ttsJobItems.id, itemIds), or(approved, isNotNull(revisionContentModules.id))),
    )
    // Revision numbers are scoped to a word, purpose and theme, so use the creation date
    // to compare revisions across scopes.
    .orderBy(
      ttsJobItems.id,
      desc(approved),
      desc(wordRevisions.createdAt),
      desc(wordRevisions.revisionNumber),
      wordRevisions.id,
      revisionContentModules.position,
    )
  for (const row of rows) {
    const pronunciation = pronunciationPayloadV1Schema.safeParse(row.payload)
    if (!pronunciation.success) continue
    const phonetic = row.accent === 'british' ? pronunciation.data.uk : pronunciation.data.us
    phonetics.set(row.itemId, phonetic)
  }
  return phonetics
}

export async function claimNextTtsJob(
  workerId: string,
  now: Date,
  staleAfterMs = 5 * 60_000,
): Promise<ClaimedTtsJob | null> {
  return db.transaction(async (tx) => {
    const staleBefore = new Date(now.getTime() - staleAfterMs)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('tts-job-claim', 0))`)
    await failExhaustedStaleTtsJobs(tx, now, staleBefore)
    const [active] = await tx
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(and(eq(ttsJobs.status, 'running'), gt(ttsJobs.lockedAt, staleBefore)))
      .limit(1)
    if (active) return null
    const [job] = await tx
      .select()
      .from(ttsJobs)
      .where(
        and(
          sql`${ttsJobs.executionSnapshot} is not null`,
          or(
            and(
              eq(ttsJobs.status, 'pending'),
              lte(ttsJobs.availableAt, now),
              sql`${ttsJobs.attempts} < ${ttsJobs.maxAttempts}`,
            ),
            and(
              eq(ttsJobs.status, 'running'),
              lte(ttsJobs.lockedAt, staleBefore),
              sql`${ttsJobs.attempts} < ${ttsJobs.maxAttempts}`,
            ),
          ),
        ),
      )
      .orderBy(asc(ttsJobs.availableAt), asc(ttsJobs.createdAt))
      .limit(1)
      .for('update', { skipLocked: true })
    if (!job) return null
    const attempt = job.attempts + 1
    const [claimed] = await tx
      .update(ttsJobs)
      .set({
        status: 'running',
        attempts: attempt,
        lockedAt: now,
        lockedBy: workerId,
        startedAt: job.startedAt ?? now,
        lastError: job.failureCode ? job.lastError : null,
        updatedAt: now,
      })
      .where(eq(ttsJobs.id, job.id))
      .returning({ id: ttsJobs.id })
    if (!claimed) return null
    const unresolvedCalls = await tx
      .update(ttsProviderCalls)
      .set({
        status: 'unknown',
        errorCategory: 'unknown',
        errorCode: 'PROVIDER_CALL_OUTCOME_UNKNOWN',
        errorMessage: '上次 Worker 中断，供应商调用结果无法确认',
        errorRetryable: false,
        completedAt: now,
      })
      .where(and(eq(ttsProviderCalls.ttsJobId, job.id), eq(ttsProviderCalls.status, 'running')))
      .returning({ itemId: ttsProviderCalls.ttsJobItemId })
    if (unresolvedCalls.length > 0) {
      await tx
        .update(ttsJobItems)
        .set({
          status: 'failed',
          errorCode: 'PROVIDER_CALL_OUTCOME_UNKNOWN',
          errorRetryable: false,
          lastError: 'PROVIDER_CALL_OUTCOME_UNKNOWN: 上次供应商调用结果无法确认，请人工重新发起',
          completedAt: now,
          updatedAt: now,
        })
        .where(
          inArray(
            ttsJobItems.id,
            unresolvedCalls.map((call) => call.itemId),
          ),
        )
    }
    const itemRows = await tx
      .select()
      .from(ttsJobItems)
      .where(
        and(
          eq(ttsJobItems.ttsJobId, job.id),
          or(
            inArray(ttsJobItems.status, ['pending', 'running']),
            and(eq(ttsJobItems.status, 'failed'), eq(ttsJobItems.errorRetryable, true)),
          ),
        ),
      )
      .orderBy(asc(ttsJobItems.position))
    if (itemRows.length > 0) {
      await tx
        .update(ttsJobItems)
        .set({
          status: 'running',
          startedAt: now,
          completedAt: null,
          errorCode: null,
          errorRetryable: null,
          lastError: null,
          updatedAt: now,
        })
        .where(
          inArray(
            ttsJobItems.id,
            itemRows.map((item) => item.id),
          ),
        )
    }
    const execution = ttsExecutionSnapshotSchema.parse(job.executionSnapshot)
    const phonetics =
      execution.provider.adapterKey === 'contexta-tts-provider'
        ? await loadWordPhonetics(
            tx,
            itemRows.filter((item) => pronunciationAccent(item.slotKey)).map((item) => item.id),
          )
        : new Map<string, string>()
    return {
      jobId: job.id,
      workerId,
      attempt,
      maxAttempts: job.maxAttempts,
      requestedByAdminUserId: job.requestedByAdminUserId,
      trigger: job.trigger as ClaimedTtsJob['trigger'],
      execution,
      items: itemRows.map((item) => ({
        id: item.id,
        revisionId: item.wordRevisionId,
        wordId: item.wordId,
        capability: item.capabilitySnapshot,
        slotKey: item.slotKey,
        slotInstanceKey: item.slotInstanceKey,
        contentRef: item.contentRef,
        sourceText: item.sourceText,
        phonetic: phonetics.get(item.id),
        sourceTextHash: item.sourceTextHash,
        language: item.language as 'en',
        accent: item.accent as 'american' | 'british',
        voiceVersionId: item.voiceVersionId,
        capabilityHash: item.capabilityHash,
        bindingMode: item.bindingMode as ClaimedTtsJobItem['bindingMode'],
        expectedBindingVersion: item.expectedBindingVersion,
      })),
    }
  })
}

export async function renewTtsJobLock(claim: ClaimedTtsJob): Promise<boolean> {
  const now = new Date()
  const updated = await db
    .update(ttsJobs)
    .set({ lockedAt: now, updatedAt: now })
    .where(
      and(
        eq(ttsJobs.id, claim.jobId),
        eq(ttsJobs.status, 'running'),
        eq(ttsJobs.lockedBy, claim.workerId),
        eq(ttsJobs.attempts, claim.attempt),
      ),
    )
    .returning({ id: ttsJobs.id })
  return updated.length === 1
}

export async function startTtsProviderCall(input: {
  claim: ClaimedTtsJob
  item: ClaimedTtsJobItem
  voiceCode: string
  voiceVersionId: string | null
  supplierVoiceId: string
}): Promise<{ id: string; startedAt: Date }> {
  return db.transaction(async (tx) => {
    // Serialize call numbering with claims and reject workers that no longer own this job.
    const [ownedJob] = await tx
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(
        and(
          eq(ttsJobs.id, input.claim.jobId),
          eq(ttsJobs.status, 'running'),
          eq(ttsJobs.lockedBy, input.claim.workerId),
          eq(ttsJobs.attempts, input.claim.attempt),
        ),
      )
      .for('update')
    if (!ownedJob) throw new Error('TTS 任务租约已经失效')
    const [previous] = await tx
      .select({ attempt: max(ttsProviderCalls.attempt) })
      .from(ttsProviderCalls)
      .where(eq(ttsProviderCalls.ttsJobItemId, input.item.id))
    const [call] = await tx
      .insert(ttsProviderCalls)
      .values({
        ttsJobId: input.claim.jobId,
        ttsJobItemId: input.item.id,
        providerVersionId:
          input.claim.execution.schemaVersion !== 'tts-execution-snapshot.v1'
            ? input.claim.execution.provider.providerVersionId
            : null,
        voiceVersionId: input.voiceVersionId,
        // Deferring an unreachable provider restores the job retry budget, but each
        // actual provider call must keep its own increasing attempt and history.
        attempt: Math.max(input.claim.attempt, (previous?.attempt ?? 0) + 1),
        adapterKey: input.claim.execution.provider.adapterKey,
        providerCode: input.claim.execution.provider.providerCode,
        voiceCode: input.voiceCode,
        supplierVoiceId:
          input.claim.execution.schemaVersion === 'tts-execution-snapshot.v3' ||
          input.claim.execution.schemaVersion === 'tts-execution-snapshot.v4'
            ? (input.claim.execution.voices.find(
                (voice) => voice.voiceVersionId === input.voiceVersionId,
              )?.supplierVoiceId ?? null)
            : input.supplierVoiceId,
        synthesisModel:
          input.claim.execution.schemaVersion === 'tts-execution-snapshot.v3' ||
          input.claim.execution.schemaVersion === 'tts-execution-snapshot.v4'
            ? (input.claim.execution.voices.find(
                (voice) => voice.voiceVersionId === input.voiceVersionId,
              )?.synthesisModel ?? null)
            : null,
        sourceTextHash: input.item.sourceTextHash,
        inputCharacters: [...input.item.sourceText].length,
        inputBytes: Buffer.byteLength(input.item.sourceText, 'utf8'),
      })
      .returning({ id: ttsProviderCalls.id, startedAt: ttsProviderCalls.startedAt })
    if (!call) throw new Error('TTS Provider Call 写入失败')
    return call
  })
}

export async function completeTtsProviderCall(
  callId: string,
  result: TtsSynthesisResult,
): Promise<void> {
  const updated = await db
    .update(ttsProviderCalls)
    .set({
      status: 'succeeded',
      supplierRequestId: result.providerRequestId,
      inputCharacters: result.usage.inputCharacters,
      inputBytes: result.usage.inputBytes,
      providerReportedTextBytes: result.usage.providerReportedTextBytes,
      latencyMs: result.latencyMs,
      completedAt: new Date(result.completedAt),
    })
    .where(and(eq(ttsProviderCalls.id, callId), eq(ttsProviderCalls.status, 'running')))
    .returning({ id: ttsProviderCalls.id })
  if (updated.length !== 1) throw new Error('TTS Provider Call 状态已经变化')
}

export async function failTtsProviderCall(
  callId: string,
  failure: TtsItemFailure & { supplierRequestId?: string | null },
): Promise<void> {
  await db
    .update(ttsProviderCalls)
    .set({
      status: failure.category === 'cancelled' ? 'cancelled' : 'failed',
      supplierRequestId: failure.supplierRequestId ?? null,
      errorCategory: failure.category ?? 'unknown',
      errorCode: failure.code,
      errorMessage: failure.message,
      errorRetryable: failure.retryable,
      completedAt: new Date(),
    })
    .where(and(eq(ttsProviderCalls.id, callId), eq(ttsProviderCalls.status, 'running')))
}

export async function persistTtsJobItemSuccess(input: {
  claim: ClaimedTtsJob
  item: ClaimedTtsJobItem
  stored: StoredAudioObject
  durationMs: number
  voiceCode: string
}): Promise<{ audioAssetId: string }> {
  return db.transaction(async (tx) => {
    const [ownedJob] = await tx
      .select({ id: ttsJobs.id })
      .from(ttsJobs)
      .where(
        and(
          eq(ttsJobs.id, input.claim.jobId),
          eq(ttsJobs.status, 'running'),
          eq(ttsJobs.lockedBy, input.claim.workerId),
          eq(ttsJobs.attempts, input.claim.attempt),
        ),
      )
      .for('update')
    if (!ownedJob) throw new Error('TTS 任务租约已经失效')
    const { wordId, revisionId } = input.item
    let currentWordBinding:
      | Awaited<ReturnType<typeof loadCurrentPronunciations>>[number]
      | undefined
    let currentRevisionBinding:
      | {
          binding: typeof revisionAudioBindings.$inferSelect
          asset: typeof audioAssets.$inferSelect
        }
      | undefined
    if (wordId) {
      const [word] = await lockPronunciationWords([wordId], tx)
      if (
        !word ||
        word.archivedAt ||
        stableGenerationHash(word.lemma) !== input.item.sourceTextHash
      ) {
        throw new Error('TTS 源词条已经变化')
      }
      currentWordBinding = (await loadCurrentPronunciations([wordId], tx)).find(
        ({ binding }) => binding.accent === input.item.accent,
      )
    } else if (revisionId) {
      const [revision] = await tx
        .select({ id: wordRevisions.id })
        .from(wordRevisions)
        .where(eq(wordRevisions.id, revisionId))
        .for('update')
      if (!revision) throw new Error('目标内容版本不存在')
      const content = await loadRevisionContentPackage(revisionId, tx)
      // The queued job's slot definition is immutable. Its text still has to match.
      const capability = input.item.capability
      if (
        !content ||
        !capability ||
        stableGenerationHash(capability) !== input.item.capabilityHash
      ) {
        throw new Error('TTS 内容规则已经变化')
      }
      const currentInput = extractTtsSourceInputs({
        capability,
        packageValue: content.packageValue,
        lemma: content.revision.lemma,
      }).find((candidate) => candidate.slotInstanceKey === input.item.slotInstanceKey)
      if (!currentInput || currentInput.sourceTextHash !== input.item.sourceTextHash) {
        throw new Error('TTS 源文本已经变化')
      }
      const [row] = await tx
        .select({ binding: revisionAudioBindings, asset: audioAssets })
        .from(revisionAudioBindings)
        .innerJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
        .where(
          and(
            eq(revisionAudioBindings.wordRevisionId, revisionId),
            eq(revisionAudioBindings.slotInstanceKey, input.item.slotInstanceKey),
            inArray(revisionAudioBindings.status, ['active', 'stale']),
          ),
        )
        .for('update', { of: revisionAudioBindings })
      currentRevisionBinding = row
    } else {
      throw new Error('TTS 音频位置缺少目标')
    }
    const current = currentWordBinding ?? currentRevisionBinding
    const currentBinding = current?.binding
    const currentBindingVersion = currentBinding?.bindingVersion ?? 0
    if (currentBindingVersion !== input.item.expectedBindingVersion) {
      throw new Error('TTS 音频槽位已经被其他任务更新')
    }
    if (
      input.item.bindingMode === 'fill_missing' &&
      currentBinding?.status === 'active' &&
      currentBinding.sourceTextHash === input.item.sourceTextHash &&
      !current?.asset.objectDeletedAt
    ) {
      throw new Error('TTS 音频槽位已经补全')
    }
    const [createdAsset] = await tx
      .insert(audioAssets)
      .values({
        storageBackend: input.stored.storageBackend,
        bucketRole: input.stored.bucketRole,
        objectKey: input.stored.objectKey,
        sha256: input.stored.sha256,
        mimeType: input.stored.mimeType,
        byteSize: input.stored.byteSize,
        durationMs: input.durationMs,
        sourceType: 'tts_generation',
        sourceRefId: input.item.id,
        providerCode: input.claim.execution.provider.providerCode,
        voiceCode: input.voiceCode,
      })
      .onConflictDoNothing({
        target: [audioAssets.sha256, audioAssets.mimeType],
        where: sql`${audioAssets.objectDeletedAt} is null`,
      })
      .returning({ id: audioAssets.id })
    const asset =
      createdAsset ??
      (
        await tx
          .select({ id: audioAssets.id })
          .from(audioAssets)
          .where(
            and(
              eq(audioAssets.sha256, input.stored.sha256),
              eq(audioAssets.mimeType, input.stored.mimeType),
              isNull(audioAssets.objectDeletedAt),
            ),
          )
          .limit(1)
      )[0]
    if (!asset) throw new Error('音频资产写入失败')
    const facts = {
      sourceTextHash: input.item.sourceTextHash,
      audioAssetId: asset.id,
      boundByTtsJobItemId: input.item.id,
    }
    if (wordId) {
      await appendWordPronunciation(tx, currentWordBinding?.binding, {
        ...facts,
        wordId,
        accent: input.item.accent,
      })
    } else if (revisionId) {
      if (currentRevisionBinding) {
        await tx
          .update(revisionAudioBindings)
          .set({ status: 'superseded' })
          .where(eq(revisionAudioBindings.id, currentRevisionBinding.binding.id))
      }
      await tx.insert(revisionAudioBindings).values({
        ...facts,
        wordRevisionId: revisionId,
        slotKey: input.item.slotKey,
        slotInstanceKey: input.item.slotInstanceKey,
        contentRef: input.item.contentRef,
        bindingVersion: currentBindingVersion + 1,
      })
    }
    await tx
      .update(ttsJobItems)
      .set({
        status: 'succeeded',
        audioAssetId: asset.id,
        completedAt: new Date(),
        errorCode: null,
        errorRetryable: null,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(ttsJobItems.id, input.item.id))
    await tx
      .update(ttsJobs)
      .set({ lockedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(ttsJobs.id, input.claim.jobId),
          eq(ttsJobs.lockedBy, input.claim.workerId),
          eq(ttsJobs.attempts, input.claim.attempt),
        ),
      )
    await appendAuditLog(
      { adminUserId: input.claim.requestedByAdminUserId },
      {
        action: wordId
          ? currentBinding
            ? 'word.pronunciation_replaced'
            : 'word.pronunciation_bound'
          : currentBinding
            ? 'word_revision.tts_replaced'
            : 'word_revision.tts_bound',
        targetType: wordId ? 'word' : 'word_revision',
        targetId: wordId ?? revisionId ?? input.item.id,
        metadata: {
          ttsJobId: input.claim.jobId,
          ttsJobItemId: input.item.id,
          trigger: input.claim.trigger,
          slotInstanceKey: input.item.slotInstanceKey,
          sourceTextHash: input.item.sourceTextHash,
          previousAudioAssetId: currentBinding?.audioAssetId ?? null,
          audioAssetId: asset.id,
          bindingVersion: currentBindingVersion + 1,
          bindingMode: input.item.bindingMode,
        },
      },
      tx,
    )
    return { audioAssetId: asset.id }
  })
}

export async function failTtsJobItem(
  claim: ClaimedTtsJob,
  itemId: string,
  error: string | TtsItemFailure,
): Promise<boolean> {
  const now = new Date()
  const failure: TtsItemFailure =
    typeof error === 'string'
      ? { code: 'TTS_ITEM_FAILED', message: error, retryable: false }
      : error
  const updated = await db
    .update(ttsJobItems)
    .set({
      status: 'failed',
      errorCode: failure.code,
      errorRetryable: failure.retryable,
      lastError: `${failure.code}: ${failure.message}`,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(ttsJobItems.id, itemId),
        eq(ttsJobItems.ttsJobId, claim.jobId),
        sql`exists (
          select 1 from ${ttsJobs}
          where ${ttsJobs.id} = ${claim.jobId}
            and ${ttsJobs.status} = 'running'
            and ${ttsJobs.lockedBy} = ${claim.workerId}
            and ${ttsJobs.attempts} = ${claim.attempt}
        )`,
      ),
    )
    .returning({ id: ttsJobItems.id })
  if (updated.length === 1) {
    await db
      .update(ttsJobs)
      .set({ lockedAt: now, updatedAt: now })
      .where(
        and(
          eq(ttsJobs.id, claim.jobId),
          eq(ttsJobs.status, 'running'),
          eq(ttsJobs.lockedBy, claim.workerId),
          eq(ttsJobs.attempts, claim.attempt),
        ),
      )
  }
  return updated.length === 1
}

export async function deferUnavailableTtsJob(
  claim: ClaimedTtsJob,
  reason = '等待语音服务恢复',
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const updated = await tx
      .update(ttsJobs)
      .set({
        status: 'pending',
        attempts: claim.attempt - 1,
        availableAt: new Date(now.getTime() + TTS_UNAVAILABLE_RETRY_MS),
        lockedAt: null,
        lockedBy: null,
        lastError: reason,
        updatedAt: now,
      })
      .where(
        and(
          eq(ttsJobs.id, claim.jobId),
          eq(ttsJobs.status, 'running'),
          eq(ttsJobs.lockedBy, claim.workerId),
          eq(ttsJobs.attempts, claim.attempt),
        ),
      )
      .returning({ id: ttsJobs.id })
    if (!updated.length) return false
    await tx
      .update(ttsJobItems)
      .set({ status: 'pending', updatedAt: now })
      .where(and(eq(ttsJobItems.ttsJobId, claim.jobId), eq(ttsJobItems.status, 'running')))
    return true
  })
}

export async function completeTtsJob(
  claim: ClaimedTtsJob,
): Promise<'succeeded' | 'failed' | 'rescheduled'> {
  const [ownedJob] = await db
    .select({ id: ttsJobs.id, failureCode: ttsJobs.failureCode, lastError: ttsJobs.lastError })
    .from(ttsJobs)
    .where(
      and(
        eq(ttsJobs.id, claim.jobId),
        eq(ttsJobs.status, 'running'),
        eq(ttsJobs.lockedBy, claim.workerId),
        eq(ttsJobs.attempts, claim.attempt),
      ),
    )
  if (!ownedJob) throw new Error('TTS 任务租约已经失效')
  const [counts] = await db
    .select({
      failed: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'failed')::int`,
      retryable: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'failed' and ${ttsJobItems.errorRetryable} is true)::int`,
      unfinished: sql<number>`count(*) filter (where ${ttsJobItems.status} not in ('succeeded', 'failed', 'cancelled'))::int`,
    })
    .from(ttsJobItems)
    .where(eq(ttsJobItems.ttsJobId, claim.jobId))
  const shouldRetry = (counts?.retryable ?? 0) > 0 && claim.attempt < claim.maxAttempts
  const status = shouldRetry
    ? 'pending'
    : (counts?.failed ?? 0) > 0 || (counts?.unfinished ?? 0) > 0
      ? 'failed'
      : 'succeeded'
  const now = new Date()
  const availableAt = shouldRetry ? new Date(now.getTime() + ttsRetryDelayMs(claim.attempt)) : now
  const completed = await db
    .update(ttsJobs)
    .set({
      status,
      availableAt,
      completedAt: shouldRetry ? null : now,
      lockedAt: null,
      lockedBy: null,
      lastError:
        status === 'failed'
          ? (ownedJob.failureCode && ownedJob.lastError) || '部分音频生成失败'
          : shouldRetry
            ? '供应商暂时不可用，任务将在退避后重试'
            : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(ttsJobs.id, claim.jobId),
        eq(ttsJobs.status, 'running'),
        eq(ttsJobs.lockedBy, claim.workerId),
      ),
    )
    .returning({ id: ttsJobs.id })
  if (completed.length !== 1) throw new Error('TTS 任务租约已经失效')
  if (shouldRetry) return 'rescheduled'
  return status === 'succeeded' ? 'succeeded' : 'failed'
}
