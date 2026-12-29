import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { generationBatches, generationRuns, ttsJobItems, ttsJobs } from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { getObjectStorageProvider } from '@/modules/object-storage'
import { batchTtsCapability } from './batch-audio-selection'
import {
  loadHistoricalBatchAudioSelection,
  planActiveTtsExecution,
  TTS_ACCENT_VOICE_UNAVAILABLE,
} from './governance-service'
import { extractTtsSourceInputs } from './source-inputs'
import { ensureTtsStorageWritable } from './storage-write-policy'
import {
  loadCurrentPronunciations,
  lockPronunciationWords,
  pronunciationAccent,
  pronunciationReading,
  readingFacts,
} from './word-pronunciation'

/** Resolve ancestry using explicit relations, never the latest revision of a word. */
export async function loadAutomaticTtsOrigin(runId: string, tx: DbTransaction) {
  const [current] = await tx.select().from(generationRuns).where(eq(generationRuns.id, runId))
  if (!current) throw new Error('音频来源内容任务不存在')
  let root = current
  const seen = new Set([root.id])
  const batchId = current.generationBatchId ?? current.originGenerationBatchId
  while (root.retryOfGenerationRunId) {
    const [parent] = await tx
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, root.retryOfGenerationRunId))
    if (
      !parent ||
      seen.has(parent.id) ||
      parent.wordId !== current.wordId ||
      parent.batchPurposeId !== current.batchPurposeId ||
      (parent.generationBatchId ?? parent.originGenerationBatchId) !== batchId
    ) {
      throw new Error('音频来源内容任务的重试关系不一致')
    }
    seen.add(parent.id)
    root = parent
  }
  if (!batchId || root.generationBatchId !== batchId) throw new Error('音频来源批次不一致')
  const [batch] = await tx
    .select({
      enabled: generationBatches.autoTtsEnabled,
      selection: generationBatches.audioSelection,
    })
    .from(generationBatches)
    .where(eq(generationBatches.id, batchId))
  if (!batch) throw new Error('音频来源批次不存在')
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`tts-content:${root.id}`}, 0))`,
  )
  return {
    current,
    root,
    enabled: batch.selection?.enabled ?? batch.enabled,
    selection: batch.selection,
  }
}

async function registerFailure(
  input: {
    rootId: string
    failedRunId: string
    code: string
    message: string
    revisionId: string
    resolvedRunId: string
  },
  actor: ContentActor,
  tx: DbTransaction,
) {
  const [record] = await tx
    .insert(ttsJobs)
    .values({
      trigger: 'automatic',
      status: 'failed',
      sourceGenerationRunId: input.failedRunId,
      rootGenerationRunId: input.rootId,
      executionSnapshot: null,
      targetRevisionId: input.revisionId ?? null,
      resolvedGenerationRunId: input.resolvedRunId ?? null,
      failureCode: input.code,
      lastError: input.message,
      requestedByAdminUserId: actor.adminUserId,
      completedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: ttsJobs.id })
  if (record)
    await appendAuditLog(
      actor,
      {
        action: 'tts_job.prerequisite_failed',
        targetType: 'tts_job',
        targetId: record.id,
        metadata: { rootRunId: input.rootId, failedRunId: input.failedRunId, code: input.code },
      },
      tx,
    )
}

export async function continueAudioAfterContent(
  runId: string,
  revisionId: string,
  tx: DbTransaction,
) {
  const { current, root, enabled, selection } = await loadAutomaticTtsOrigin(runId, tx)
  if (!enabled) return
  const actor: ContentActor = {
    adminUserId: current.requestedByAdminUserId,
    role: 'admin',
    requestId: `generation-run:${runId}`,
  }
  if (current.retryOfGenerationRunId) {
    // Compatibility only: preserve and bind a prerequisite record written by
    // the previous implementation. New content failures never create one.
    const [resolved] = await tx
      .update(ttsJobs)
      .set({
        targetRevisionId: revisionId,
        resolvedGenerationRunId: runId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ttsJobs.rootGenerationRunId, root.id),
          eq(ttsJobs.failureCode, 'CONTENT_GENERATION_FAILED'),
          isNull(ttsJobs.targetRevisionId),
          isNull(ttsJobs.executionSnapshot),
        ),
      )
      .returning({ id: ttsJobs.id })
    if (resolved)
      await appendAuditLog(
        actor,
        {
          action: 'tts_job.content_recovered',
          targetType: 'tts_job',
          targetId: resolved.id,
          metadata: { rootRunId: root.id, resolvedRunId: runId, revisionId },
        },
        tx,
      )
  }
  const [existing] = await tx
    .select({ id: ttsJobs.id })
    .from(ttsJobs)
    .where(eq(ttsJobs.sourceGenerationRunId, runId))
  if (existing) return
  const content = await loadRevisionContentPackage(revisionId, tx)
  if (!content) return
  const environment = getServerEnvironment().APP_ENV
  const capability = batchTtsCapability(
    selection ?? (await loadHistoricalBatchAudioSelection(environment, actor, tx)),
  )
  if (!capability.requiredSlots.length) return
  const wordId = content.revision.wordId
  const hasPronunciation = capability.requiredSlots.some(({ slotKey }) =>
    pronunciationAccent(slotKey),
  )
  const [word] = hasPronunciation ? await lockPronunciationWords([wordId], tx) : []
  const inputs = extractTtsSourceInputs({
    capability,
    packageValue: content.packageValue,
    lemma: word?.lemma ?? content.revision.lemma,
  })
  const bindings = hasPronunciation ? await loadCurrentPronunciations([wordId], tx) : []
  const activeItems = hasPronunciation
    ? await tx
        .select({
          accent: ttsJobItems.accent,
          hash: ttsJobItems.sourceTextHash,
          readingKey: ttsJobItems.readingKey,
        })
        .from(ttsJobItems)
        .where(
          and(eq(ttsJobItems.wordId, wordId), inArray(ttsJobItems.status, ['pending', 'running'])),
        )
    : []
  const pronunciation = content.packageValue.modules.find(
    ({ moduleType }) => moduleType === 'pronunciation',
  )
  const candidates = inputs.flatMap((input) => {
    const accent = pronunciationAccent(input.slotKey)
    if (!accent)
      return [
        {
          input,
          wordId: null as string | null,
          reading: readingFacts(null),
          expectedBindingVersion: 0,
        },
      ]
    if (!word || word.archivedAt) return []
    const reading = pronunciationReading(pronunciation?.payload, accent)
    const current = bindings.find(
      ({ binding }) => binding.accent === accent && binding.readingKey === reading.readingKey,
    )
    if (
      (current?.binding.status === 'active' &&
        current.binding.sourceTextHash === input.sourceTextHash &&
        !current.asset.objectDeletedAt) ||
      activeItems.some(
        (item) =>
          item.accent === accent &&
          item.readingKey === reading.readingKey &&
          item.hash === input.sourceTextHash,
      )
    )
      return []
    return [
      { input, wordId, reading, expectedBindingVersion: current?.binding.bindingVersion ?? 0 },
    ]
  })
  if (!candidates.length) return
  const plan = await planActiveTtsExecution(
    environment,
    candidates.map(({ input }) => input.accent),
    actor,
    tx,
  )
  let storageFailure: string | null = null
  if (plan.ok) {
    try {
      await ensureTtsStorageWritable(getObjectStorageProvider(plan.snapshot.storage.adapterKey))
    } catch (error) {
      if (!(error instanceof ContentServiceError)) throw error
      storageFailure = '音频存储暂不可写，请恢复后重试音频'
    }
  }
  if (storageFailure) {
    await registerFailure(
      {
        rootId: runId,
        failedRunId: runId,
        code: 'TTS_STORAGE_UNAVAILABLE',
        message: storageFailure,
        revisionId,
        resolvedRunId: runId,
      },
      actor,
      tx,
    )
    return
  }
  if (!plan.ok && !plan.voiceFailures.length) return
  const failureByAccent = new Map(
    plan.voiceFailures.map(({ accent, message }) => [accent, message]),
  )
  const failureCode = failureByAccent.size ? TTS_ACCENT_VOICE_UNAVAILABLE : null
  const now = new Date()
  const [job] = await tx
    .insert(ttsJobs)
    .values({
      trigger: 'automatic',
      sourceGenerationRunId: runId,
      targetRevisionId: revisionId,
      resolvedGenerationRunId: runId,
      executionSnapshot: plan.ok ? plan.snapshot : null,
      rootGenerationRunId: plan.ok ? null : runId,
      status: plan.ok ? 'pending' : 'failed',
      failureCode,
      lastError: plan.voiceFailures.map(({ message }) => message).join(' ') || null,
      completedAt: plan.ok ? null : now,
      requestedByAdminUserId: actor.adminUserId,
    })
    .returning({ id: ttsJobs.id })
  if (!job) throw new ContentServiceError('创建自动音频任务失败', 'INVALID_STATE')
  const capabilityHash = stableGenerationHash(capability)
  const items = candidates
    .filter(
      ({ input }) =>
        (plan.ok && plan.coveredAccents.includes(input.accent)) ||
        failureByAccent.has(input.accent),
    )
    .map(({ input, wordId, reading, expectedBindingVersion }, index) => {
      const failure = failureByAccent.get(input.accent)

      return {
        ...input,
        ttsJobId: job.id,
        voiceVersionId: plan.ok ? plan.voiceVersionIds[input.accent] : null,
        wordRevisionId: wordId ? null : revisionId,
        wordId,
        ...reading,
        position: index + 1,
        capabilityHash,
        capabilitySnapshot: capability,
        expectedBindingVersion,
        status: failure ? ('failed' as const) : ('pending' as const),
        errorCode: failure ? TTS_ACCENT_VOICE_UNAVAILABLE : null,
        errorRetryable: failure ? false : null,
        lastError: failure ?? null,
        completedAt: failure ? now : null,
      }
    })
  await tx.insert(ttsJobItems).values(items)
  await appendAuditLog(
    actor,
    {
      action: 'word_revision.tts_requested',
      targetType: 'tts_job',
      targetId: job.id,
      metadata: {
        trigger: 'automatic',
        sourceGenerationRunId: runId,
        revisionIds: [revisionId],
        itemCount: items.length,
        failureCode,
      },
    },
    tx,
  )
}
