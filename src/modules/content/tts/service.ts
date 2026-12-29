import { and, asc, eq, inArray, ne, not, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  audioAssets,
  revisionAudioBindings,
  ttsJobItems,
  ttsJobs,
  wordRevisions,
} from '@/db/schema'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  ttsContentSlotKeySchema,
  ttsContentSlotKeys,
} from '@/modules/content/generation/tts-capabilities'
import { loadRevisionContentPackage } from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import { lockThemeForExistingContent } from '@/modules/content/theme-service'
import { getResourceStorageProvider } from '@/modules/object-storage'
import { resolveAccentVoices } from '@/modules/system-parameters/service'
import { expectedTtsCapability } from './batch-audio-selection'
import type { RevisionTtsPlan } from './contracts'
import { loadQuestionContextRevisions } from './delivery-readiness'
import {
  activeAudioForSlot,
  resolvedFailedItems,
  resolvedPrerequisiteFailures,
} from './failure-resolution'
import {
  NoUsableTtsVoiceError,
  resolveActiveTtsExecution,
  TTS_ACCENT_VOICE_UNAVAILABLE,
} from './governance-service'
import { extractTtsSourceInputs, ttsSourceInputsFromTexts } from './source-inputs'
import { ensureTtsStorageWritable } from './storage-write-policy'
import {
  loadCurrentPronunciations,
  loadDefaultPronunciations,
  lockPronunciationWords,
  pronunciationAccent,
  pronunciationReading,
  pronunciationSlot,
} from './word-pronunciation'

const manualTtsInputSchema = z
  .strictObject({
    revisionIds: z.array(z.uuid()).max(100).default([]),
    wordIds: z.array(z.uuid()).max(100).default([]),
    mode: z.enum(['fill_missing', 'replace']).default('fill_missing'),
    // Limits the job to these slots of a single revision; omitted means every slot.
    slotInstanceKeys: z.array(z.string().trim().min(1).max(240)).min(1).max(200).optional(),
    // Limits the job to these kinds of audio on every revision; a revision whose content does not
    // need a kind contributes nothing for it.
    slotKeys: z.array(ttsContentSlotKeySchema).min(1).max(ttsContentSlotKeys.length).optional(),
  })
  .refine(({ revisionIds, wordIds }) => revisionIds.length + wordIds.length > 0)

export async function createManualTtsJob(
  rawInput: unknown,
  actor: ContentActor,
  options?: {
    transaction?: DbTransaction
    retryOfTtsJobId?: string
    /** The bulk operation this job belongs to; its retries inherit it. */
    batchId?: string
    frozenReadings?: ReadonlyMap<string, ReturnType<typeof pronunciationReading>>
  },
): Promise<{
  jobId: string
  revisionCount: number
  itemCount: number
  created: boolean
  /** Slots skipped because their accent is set to not generate. */
  skippedItemCount: number
}> {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权生成内容音频', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = manualTtsInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ContentServiceError('请选择要生成音频的内容版本', 'VALIDATION_FAILED', {
      revisionIds: parsed.error.issues.map((issue) => issue.message),
    })
  }
  const storageProvider = await getResourceStorageProvider('content')
  await ensureTtsStorageWritable(storageProvider)
  const revisionIds = [...new Set(parsed.data.revisionIds)]
  if (revisionIds.length !== parsed.data.revisionIds.length) {
    throw new ContentServiceError('内容版本不能重复选择', 'VALIDATION_FAILED')
  }
  const selectedSlots = parsed.data.slotInstanceKeys ? new Set(parsed.data.slotInstanceKeys) : null
  if (selectedSlots && revisionIds.length + parsed.data.wordIds.length !== 1) {
    throw new ContentServiceError('只能为单个内容版本指定音频位置', 'VALIDATION_FAILED')
  }
  const selectedKinds = parsed.data.slotKeys ? new Set<string>(parsed.data.slotKeys) : null
  if (selectedSlots && selectedKinds) {
    throw new ContentServiceError('音频位置和音频种类不能同时指定', 'VALIDATION_FAILED')
  }

  const write = async (tx: DbTransaction) => {
    const revisions = revisionIds.length
      ? await tx
          .select({
            id: wordRevisions.id,
            themeId: wordRevisions.themeId,
            wordId: wordRevisions.wordId,
          })
          .from(wordRevisions)
          .where(inArray(wordRevisions.id, revisionIds))
          .orderBy(asc(wordRevisions.id))
          .for('update')
      : []
    if (revisions.length !== revisionIds.length) {
      throw new ContentServiceError('部分内容版本不存在', 'NOT_FOUND')
    }
    const wordIds = [
      ...new Set([...revisions.map((revision) => revision.wordId), ...parsed.data.wordIds]),
    ]
    const wordRows = await lockPronunciationWords(wordIds, tx)
    if (wordRows.length !== wordIds.length) {
      throw new ContentServiceError('部分词条不存在', 'NOT_FOUND')
    }
    if (wordRows.some((word) => word.archivedAt)) {
      throw new ContentServiceError('词条已归档，不能创建音频任务', 'INVALID_STATE')
    }
    for (const themeId of [...new Set(revisions.map((revision) => revision.themeId))].sort()) {
      await lockThemeForExistingContent(themeId, actor, tx)
    }
    const britishRequested =
      selectedSlots?.has('word.pronunciation.uk') || selectedKinds?.has('word.pronunciation.uk')
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tts-provider:active'))`)
    const configuration = await resolveAccentVoices(tx)
    const british = Boolean(britishRequested) || configuration.accents.british.status !== 'unset'
    // A question context chosen on purpose counts even for content that has none yet.
    const questionRequested =
      selectedKinds?.has('question.context') ||
      [...(selectedSlots ?? [])].some((slot) => slot.startsWith('question.context:'))
    const questionContexts = await loadQuestionContextRevisions(
      revisions.map((revision) => revision.id),
      tx,
    )
    const capabilityFor = (questionContext: boolean) => {
      const capability = expectedTtsCapability({ british, questionContext })
      return { capability, capabilityHash: stableGenerationHash(capability) }
    }
    const plans: Array<RevisionTtsPlan & { wordId: string; pronunciation: unknown }> = []
    for (const revision of revisions) {
      const content = await loadRevisionContentPackage(revision.id, tx)
      if (!content) {
        throw new ContentServiceError('内容版本尚未生成完整文本，不能生成音频', 'INVALID_STATE')
      }
      const { capability, capabilityHash } = capabilityFor(
        Boolean(questionRequested) || questionContexts.has(revision.id),
      )
      plans.push({
        revisionId: revision.id,
        wordId: revision.wordId,
        pronunciation: content.packageValue.modules.find(
          ({ moduleType }) => moduleType === 'pronunciation',
        )?.payload,
        capability,
        capabilityHash,
        inputs: extractTtsSourceInputs({
          capability,
          packageValue: content.packageValue,
          lemma: content.revision.lemma,
        }),
      })
    }
    const defaults = await loadDefaultPronunciations(
      options?.frozenReadings ? [] : parsed.data.wordIds,
      tx,
    )
    for (const word of wordRows.filter((row) => parsed.data.wordIds.includes(row.id))) {
      const { capability, capabilityHash } = capabilityFor(false)
      plans.push({
        revisionId: word.id,
        wordId: word.id,
        pronunciation: defaults.get(word.id),
        capability,
        capabilityHash,
        inputs: ttsSourceInputsFromTexts(capability, {
          lemma: word.lemma,
          reading: null,
          questions: [],
        }),
      })
    }
    for (const plan of plans) {
      if (
        selectedSlots &&
        [...selectedSlots].some(
          (slot) => !plan.inputs.some((item) => item.slotInstanceKey === slot),
        )
      ) {
        throw new ContentServiceError('所选音频位置不属于该内容', 'VALIDATION_FAILED')
      }
      plan.inputs = plan.inputs.filter(
        (item) =>
          (!selectedSlots || selectedSlots.has(item.slotInstanceKey)) &&
          (!selectedKinds || selectedKinds.has(item.slotKey)),
      )
    }

    const [currentBindings, pronunciation, activeItems] = await Promise.all([
      tx
        .select({
          revisionId: revisionAudioBindings.wordRevisionId,
          slotInstanceKey: revisionAudioBindings.slotInstanceKey,
          sourceTextHash: revisionAudioBindings.sourceTextHash,
          bindingVersion: revisionAudioBindings.bindingVersion,
          status: revisionAudioBindings.status,
          objectDeletedAt: audioAssets.objectDeletedAt,
        })
        .from(revisionAudioBindings)
        .innerJoin(audioAssets, eq(audioAssets.id, revisionAudioBindings.audioAssetId))
        .where(
          and(
            inArray(revisionAudioBindings.wordRevisionId, revisionIds),
            ne(revisionAudioBindings.status, 'superseded'),
          ),
        ),
      loadCurrentPronunciations(wordIds, tx),
      tx
        .select({
          wordId: ttsJobItems.wordId,
          jobId: ttsJobItems.ttsJobId,
          revisionId: ttsJobItems.wordRevisionId,
          slotInstanceKey: ttsJobItems.slotInstanceKey,
          sourceTextHash: ttsJobItems.sourceTextHash,
          readingKey: ttsJobItems.readingKey,
        })
        .from(ttsJobItems)
        .where(
          and(
            or(
              inArray(ttsJobItems.wordRevisionId, revisionIds),
              inArray(ttsJobItems.wordId, wordIds),
            ),
            inArray(ttsJobItems.status, ['pending', 'running']),
          ),
        ),
    ])
    const bindingBySlot = new Map(
      currentBindings.map((binding) => [
        `${binding.revisionId}:${binding.slotInstanceKey}`,
        { ...binding, available: binding.status === 'active' && !binding.objectDeletedAt },
      ]),
    )
    const pronunciationBySlot = new Map(
      pronunciation.map(({ binding, asset }) => [
        `${binding.wordId}:${pronunciationSlot(binding.accent)}:${binding.readingKey}`,
        { ...binding, available: binding.status === 'active' && !asset.objectDeletedAt },
      ]),
    )
    const activeBySource = new Map(
      activeItems.map((item) => [
        `${item.wordId ?? item.revisionId}:${item.slotInstanceKey}${item.wordId ? `:${item.readingKey}` : ''}:${item.sourceTextHash}`,
        item.jobId,
      ]),
    )
    const included = new Set<string>()
    let existingJobId: string | undefined
    const candidates = plans.flatMap((plan) =>
      plan.inputs.flatMap((input) => {
        const accent = pronunciationAccent(input.slotKey)
        const wordId = accent ? plan.wordId : null
        const reading = accent
          ? (options?.frozenReadings?.get(input.slotInstanceKey) ??
            pronunciationReading(plan.pronunciation, accent))
          : null
        const slotIdentity = `${wordId ?? plan.revisionId}:${input.slotInstanceKey}${reading ? `:${reading.readingKey}` : ''}`
        const binding = (wordId ? pronunciationBySlot : bindingBySlot).get(slotIdentity)
        if (
          parsed.data.mode === 'fill_missing' &&
          binding?.available &&
          binding.sourceTextHash === input.sourceTextHash
        )
          return []
        const activeJobId = activeBySource.get(`${slotIdentity}:${input.sourceTextHash}`)
        existingJobId ??= activeJobId
        if (included.has(slotIdentity) || activeJobId) return []
        included.add(slotIdentity)
        return [
          {
            revisionId: plan.revisionId,
            wordId,
            reading,
            capability: plan.capability,
            capabilityHash: plan.capabilityHash,
            input,
            bindingMode: parsed.data.mode,
            expectedBindingVersion: binding?.bindingVersion ?? 0,
          },
        ]
      }),
    )
    if (candidates.length === 0) {
      if (existingJobId) {
        return {
          jobId: existingJobId,
          revisionCount: 0,
          itemCount: 0,
          created: false,
          skippedItemCount: 0,
        }
      }
      throw new ContentServiceError(
        parsed.data.mode === 'replace'
          ? '所选内容没有需要替换的音频'
          : '所选内容没有缺失或失败的音频槽位',
        'INVALID_STATE',
      )
    }

    const {
      snapshot: executionSnapshot,
      coveredAccents,
      voiceVersionIds,
      voiceFailures,
    } = await resolveActiveTtsExecution(
      getServerEnvironment().APP_ENV,
      candidates.map((candidate) => candidate.input.accent),
      actor,
      tx,
      configuration,
    )
    const failureByAccent = new Map(voiceFailures.map(({ accent, message }) => [accent, message]))
    const covered = candidates.filter(
      ({ input }) => coveredAccents.includes(input.accent) || failureByAccent.has(input.accent),
    )
    const [job] = await tx
      .insert(ttsJobs)
      .values({
        trigger: 'manual',
        retryOfTtsJobId: options?.retryOfTtsJobId,
        batchId: options?.batchId,
        executionSnapshot,
        failureCode: voiceFailures.length ? TTS_ACCENT_VOICE_UNAVAILABLE : null,
        lastError: voiceFailures.map(({ message }) => message).join(' ') || null,
        requestedByAdminUserId: actor.adminUserId,
      })
      .returning({ id: ttsJobs.id })
    if (!job) throw new ContentServiceError('创建音频任务失败', 'INVALID_STATE')

    const now = new Date()
    const items = covered.map((candidate) => {
      const { input } = candidate
      const failure = failureByAccent.get(input.accent)
      return {
        ttsJobId: job.id,
        wordRevisionId: candidate.wordId ? null : candidate.revisionId,
        wordId: candidate.wordId,
        ...candidate.reading,
        slotKey: input.slotKey,
        slotInstanceKey: input.slotInstanceKey,
        contentRef: input.contentRef,
        sourceText: input.sourceText,
        sourceTextHash: input.sourceTextHash,
        capabilityHash: candidate.capabilityHash,
        capabilitySnapshot: candidate.capability,
        language: input.language,
        accent: input.accent,
        voiceVersionId: voiceVersionIds[input.accent],
        status: failure ? ('failed' as const) : ('pending' as const),
        errorCode: failure ? TTS_ACCENT_VOICE_UNAVAILABLE : null,
        errorRetryable: failure ? false : null,
        lastError: failure ?? null,
        completedAt: failure ? now : null,
        bindingMode: candidate.bindingMode,
        expectedBindingVersion: candidate.expectedBindingVersion,
      }
    })
    await tx.insert(ttsJobItems).values(
      items.map((item, index) => ({
        ...item,
        position: index + 1,
      })),
    )
    await appendAuditLog(
      actor,
      {
        action: 'word_revision.tts_requested',
        targetType: 'tts_job',
        targetId: job.id,
        metadata: {
          trigger: 'manual',
          mode: parsed.data.mode,
          ...(parsed.data.slotKeys ? { slotKeys: parsed.data.slotKeys } : {}),
          ...(options?.batchId ? { batchId: options.batchId } : {}),
          revisionIds,
          wordIds: [...new Set(items.flatMap((item) => (item.wordId ? [item.wordId] : [])))],
          itemCount: items.length,
          executionSnapshot,
        },
      },
      tx,
    )
    return {
      jobId: job.id,
      revisionCount: new Set(covered.map((candidate) => candidate.revisionId)).size,
      itemCount: items.length,
      created: true,
      skippedItemCount: candidates.length - covered.length,
    }
  }
  return options?.transaction ? write(options.transaction) : db.transaction(write)
}

/** Retry failed slots through the normal fill-missing flow and its revision locks. */
export async function retryFailedTtsJobs(
  rawIds: unknown,
  actor: ContentActor,
  rawRevisionIds?: unknown,
  rawItemIds?: unknown,
) {
  if (!hasAdminPermission(actor.role, { content: ['update'] })) {
    throw new ContentServiceError('当前角色无权生成内容音频', 'INSUFFICIENT_PERMISSION')
  }
  const parsed = z.array(z.uuid()).min(1).max(20).safeParse(rawIds)
  if (!parsed.success) throw new ContentServiceError('请选择失败的音频任务', 'VALIDATION_FAILED')
  const ids = [...new Set(parsed.data)]
  const parsedScope = z.array(z.uuid()).min(1).max(100).optional().safeParse(rawRevisionIds)
  if (!parsedScope.success)
    throw new ContentServiceError('请选择有效的内容版本', 'VALIDATION_FAILED')
  const scope = parsedScope.data
  const parsedItems = z.array(z.uuid()).min(1).max(100).optional().safeParse(rawItemIds)
  if (!parsedItems.success) throw new ContentServiceError('请选择有效的音频项', 'VALIDATION_FAILED')
  const itemIds = parsedItems.data

  let created = 0
  let skipped = 0
  const errors: string[] = []
  for (const jobId of ids) {
    try {
      const outcome = await db.transaction(async (tx) => {
        const [source] = await tx.select().from(ttsJobs).where(eq(ttsJobs.id, jobId)).for('update')
        // A waiting job can already have failed slots after an interrupted call.
        if (!source || !['pending', 'failed', 'running'].includes(source.status))
          throw new ContentServiceError('所选任务不是失败的音频任务', 'INVALID_STATE')
        const [resolution] = await tx
          .select({ resolved: resolvedFailedItems(ttsJobs.id) })
          .from(ttsJobs)
          .where(eq(ttsJobs.id, jobId))
        if (
          resolution?.resolved ||
          (await resolvedPrerequisiteFailures(eq(ttsJobs.id, jobId), tx)).length > 0
        )
          return { created: 0, skipped: 0, errors: ['音频已补齐，无需重试'] }
        // Revision locks and active slot checks below deduplicate retries. A child
        // processing another revision must not block this logical task's retry.
        const items = await tx
          .select({
            revisionId: ttsJobItems.wordRevisionId,
            slot: ttsJobItems.slotInstanceKey,
            wordId: sql<string | null>`coalesce(${ttsJobItems.wordId}, case
              when ${ttsJobItems.slotKey} in ('word.pronunciation.us', 'word.pronunciation.uk')
              then (select word_id from ${wordRevisions} where id = ${ttsJobItems.wordRevisionId}) end)`,
            phonetic: ttsJobItems.phonetic,
            readingKey: ttsJobItems.readingKey,
            bindingMode: ttsJobItems.bindingMode,
          })
          .from(ttsJobItems)
          .where(
            and(
              eq(ttsJobItems.ttsJobId, jobId),
              eq(ttsJobItems.status, 'failed'),
              itemIds ? inArray(ttsJobItems.id, itemIds) : undefined,
              scope
                ? or(
                    inArray(ttsJobItems.wordRevisionId, scope),
                    inArray(ttsJobItems.wordId, scope),
                    // A version's task includes its word's pronunciation; in a batch it is separate.
                    itemIds || !source.batchId
                      ? inArray(
                          ttsJobItems.wordId,
                          tx
                            .select({ id: wordRevisions.wordId })
                            .from(wordRevisions)
                            .where(inArray(wordRevisions.id, scope)),
                        )
                      : undefined,
                  )
                : undefined,
              not(
                activeAudioForSlot(
                  ttsJobItems.wordRevisionId,
                  ttsJobItems.slotInstanceKey,
                  ttsJobItems.sourceTextHash,
                  {
                    bindingMode: ttsJobItems.bindingMode,
                    expectedBindingVersion: ttsJobItems.expectedBindingVersion,
                    wordId: ttsJobItems.wordId,
                    readingKey: ttsJobItems.readingKey,
                    createdAt: ttsJobItems.createdAt,
                  },
                ),
              ),
            ),
          )
        type RetryGroup = {
          targetId: string
          slots: Set<string>
          readings: Map<string, ReturnType<typeof pronunciationReading>>
          replace: boolean
        }
        const groups: RetryGroup[] = []
        for (const item of items) {
          const targetId = item.wordId ?? item.revisionId
          if (!targetId) continue
          const group = groups.find(
            (group) => group.targetId === targetId && !group.readings.has(item.slot),
          ) ?? {
            targetId,
            slots: new Set<string>(),
            readings: new Map<string, ReturnType<typeof pronunciationReading>>(),
            replace: false,
          }
          if (!groups.includes(group)) groups.push(group)
          group.slots.add(item.slot)
          if (item.wordId)
            group.readings.set(item.slot, { phonetic: item.phonetic, readingKey: item.readingKey })
          group.replace ||= item.bindingMode === 'replace'
        }
        if (
          !source.executionSnapshot &&
          !itemIds &&
          !groups.length &&
          source.failureCode !== TTS_ACCENT_VOICE_UNAVAILABLE
        ) {
          if (!source.targetRevisionId)
            throw new ContentServiceError('请先重试内容', 'INVALID_STATE')
          if (scope && !scope.includes(source.targetRevisionId))
            throw new ContentServiceError('音频任务不属于所选内容版本', 'INVALID_STATE')
          groups.push({
            targetId: source.targetRevisionId,
            slots: new Set(),
            readings: new Map(),
            replace: false,
          })
        }
        if (!groups.length)
          throw new ContentServiceError('所选任务没有可重试的失败音频', 'INVALID_STATE')
        let count = 0
        let uncovered = 0
        let active = false
        const voiceErrors: NoUsableTtsVoiceError[] = []
        for (const { targetId, slots, readings, replace } of groups.sort((left, right) =>
          left.targetId.localeCompare(right.targetId),
        )) {
          const word = readings.size > 0
          try {
            const result = await createManualTtsJob(
              {
                ...(word ? { wordIds: [targetId] } : { revisionIds: [targetId] }),
                mode: replace ? 'replace' : 'fill_missing',
                ...(slots.size ? { slotInstanceKeys: [...slots] } : {}),
              },
              actor,
              {
                transaction: tx,
                retryOfTtsJobId: jobId,
                batchId: source.batchId ?? undefined,
                frozenReadings: word ? readings : undefined,
              },
            )
            count += result.itemCount
            uncovered += result.skippedItemCount
            active ||= !result.created
          } catch (error) {
            if (!(error instanceof NoUsableTtsVoiceError)) throw error
            voiceErrors.push(error)
            if (error.skippedAccents) uncovered += slots.size
          }
        }
        return {
          created: count,
          skipped: uncovered,
          errors: [
            ...voiceErrors
              .filter((error) => !error.skippedAccents || (!count && !active))
              .map((error) => error.message),
            ...(active ? ['部分音频已在处理中'] : []),
          ],
        }
      })
      created += outcome.created
      skipped += outcome.skipped
      errors.push(...outcome.errors)
    } catch (error) {
      errors.push(error instanceof ContentServiceError ? error.message : '部分音频任务创建失败')
    }
  }
  return { created, skipped, errors: [...new Set(errors)] }
}

export async function assertTtsJobExists(jobId: string): Promise<void> {
  const [job] = await db.select({ id: ttsJobs.id }).from(ttsJobs).where(eq(ttsJobs.id, jobId))
  if (!job) throw new ContentServiceError('音频任务不存在', 'NOT_FOUND')
}
