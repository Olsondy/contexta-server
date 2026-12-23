import { and, asc, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  approvedGenerationSchemes,
  backgroundJobs,
  contentThemes,
  generationBatches,
  generationBatchPurposes,
  generationModelVersions,
  generationProviderCallDiagnostics,
  generationProviderCalls,
  generationProviderVersions,
  generationRunStages,
  generationRuns,
  generationSelectionSnapshots,
  generationSelectionSnapshotWords,
  learningPurposes,
  ttsJobs,
  wordRevisions,
  words,
} from '@/db/schema'
import { addCalendarDays, businessDate } from '@/lib/business-calendar'
import { hasAdminPermission } from '@/modules/auth/roles'
import type { ContentScope } from '@/modules/content/content-scope-presentation'
import { isLowQualityGrade } from '@/modules/content/quality/presentation'
import {
  type ContentQualityBadge,
  loadRevisionQuality,
  toQualityBadge,
} from '@/modules/content/quality/report-service'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'
import {
  type AudioAccent,
  type AudioKind,
  type BatchAudioSelection,
  defaultAudioKinds,
} from '@/modules/content/tts/batch-audio-selection'
import { escapeLike } from '@/modules/content/word-rules'
import { conversationTaskSummarySchema } from './conversation-task-contracts'
import { type OutputStop, summarizeOutputStops } from './output-checkpoint'
import {
  countGenerationAttempts,
  deriveProductionBatchCounts,
  type GenerationTaskAttempt,
  isRegenerationAttempt,
  summarizeGenerationTasks,
} from './production-contracts'
import {
  countPausedRuns,
  isOutputStopped,
  isRepetitionStopped,
  summarizeRepetitionStops,
} from './repetition-checkpoint'
import {
  BATCH_TASK_PREVIEW,
  TASK_BATCH_PAGE_SIZE,
  type TaskCenterQuery,
  validationFailureReasons,
} from './task-center-presentation'

export type GenerationTaskRunDto = {
  runId: string
  retryOfRunId: string | null
  attemptKind?: 'generate' | 'retry' | 'regenerate'
  operatorNote?: string | null
  model: { provider: string; model: string; modelVersionId: string } | null
  wordId: string
  lemma: string
  /** Learning purpose the Run generates for; a word may appear once per purpose. */
  purposeName: string
  themeId?: string
  themeName?: string
  purposeId?: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  job: {
    id: string
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
    attempts: number
    maxAttempts: number
    availableAt: string
    lockedAt: string | null
    lockedBy: string | null
    lastError: string | null
  }
  stages: Array<{
    name: 'content'
    status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
    repairCount: number
    outputHash: string | null
    lastError: Record<string, unknown> | null
  }>
  calls: Array<{
    id: string
    stage: 'content'
    operation: string
    status: 'running' | 'succeeded' | 'failed' | 'unknown' | 'cancelled'
    provider: string
    model: string
    supplierRequestId: string | null
    inputTokens: number | null
    outputTokens: number | null
    cacheTokens: number | null
    costMicros: number | null
    costCurrency: string | null
    costSource: 'provider_reported' | 'estimated' | 'unknown'
    latencyMs: number | null
    errorCategory: string | null
    errorRetryable: boolean | null
    renderedPromptHash: string
    /** A model answer, validation result or accepted output can be read for this call. */
    hasDiagnostics: boolean
  }>
  revision: {
    id: string
    number: number
    status: 'draft' | 'in_review' | 'approved'
    /** Quality grade of the draft's current content; null until graded (ADR 0092). */
    quality: ContentQualityBadge | null
  } | null
  inputSchemaVersion: string
  inputHash: string
  schemeHash: string
  lastError: Record<string, unknown> | null
  /** Content validation items of a failed Run; readable without technical details. */
  failureReasons: string[]
  /** Cancelled by the repetition checkpoint rather than by an operator (ADR 0110). */
  stoppedByRepetition: boolean
  /** Cancelled by the output checkpoint (ADR 0122). */
  stoppedByOutput: boolean
  /** Deferred because its Provider could not be reached; it continues once the Provider answers. */
  waitingForProvider: boolean
  createdAt: string
  startedAt: string | null
  completedAt: string | null
}

export type GenerationTaskActivityDay = 'today' | 'yesterday' | 'recent' | 'earlier'

/** One (purpose, word) task of a Batch, summarized across its retries and regenerations. */
export type GenerationTaskWordTaskDto = {
  key: string
  wordId: string
  lemma: string
  purposeName: string
  themeId?: string
  themeName?: string
  purposeId?: string
  status: GenerationTaskRunDto['status']
  /** Draft from the latest attempt that produced one. */
  revision: GenerationTaskRunDto['revision']
  /** First content validation reason of a failed latest attempt; readable without technical details. */
  failureReason: string | null
  /** How long the latest finished attempt ran. */
  durationMs: number | null
  /** Automatic audio job of the attempt that produced the draft, when the Batch generates audio. */
  audioStatus: GenerationTaskRunDto['status'] | null
  retries: number
  regenerations: number
  latestRegenerationFailed: boolean
  /** When the latest attempt was submitted, matching the displayed duration. */
  createdAt: string
  updatedAt: string
}

export type GenerationTaskBatchDto = {
  id: string
  status: 'pending' | 'running' | 'succeeded' | 'partially_succeeded' | 'failed' | 'cancelled'
  approvedSchemeId: string
  schemeName: string
  schemeHash: string
  /** Unique words in the frozen selection; distinct from per-purpose Run count. */
  wordCount: number
  /** Business context, readable even when technical snapshots are redacted. */
  purposeNames: string[]
  /** Each confirmed purpose with the theme it was generated under, in scheme order. */
  scopes: ContentScope[]
  model: { provider: string; model: string; modelVersionId: string | null }
  automaticTts: {
    enabled: boolean
    providerCode: string | null
    voiceCodes: string[]
    counts: Record<'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled', number>
  }
  snapshot: {
    approvedSchemeSchemaVersion: string
    selectionSnapshotId: string
    modelSelectionHash: string
    agentConfigurationHash: string | null
    agentDefinitionVersion: string | null
    purposeNames: string[]
  }
  /** Word tasks by their state across every attempt; a task that produced a draft stays succeeded. */
  counts: Record<
    'total' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped' | 'unknown',
    number
  >
  attempts: {
    retries: number
    regenerations: number
    /** Generated tasks whose latest regeneration failed; their earlier draft remains. */
    regenerationFailures: number
  }
  /**
   * Word tasks, most recently changed first. Only the open Batch carries all of them; listed
   * Batches carry the first `BATCH_TASK_PREVIEW`, with `taskSummary` describing the full set.
   */
  tasks: GenerationTaskWordTaskDto[]
  taskSummary: { total: number; lowQuality: number; purposeCount: number }
  /**
   * Purpose groups the repetition checkpoint stopped and nobody has continued yet (ADR 0110).
   * `value` is a share between 0 and 1; `word` names the recurring proper noun.
   */
  repetitionStops: Array<{
    batchPurposeId: string
    purposeName: string
    themeName: string
    signal: 'reading-openings' | 'question-openings' | 'proper-noun'
    value: number
    word?: string
    stoppedCount: number
  }>
  /** Purpose groups the output checkpoint stopped and nobody has continued yet (ADR 0122). */
  outputStops: Array<
    OutputStop & {
      batchPurposeId: string
      purposeName: string
      themeName: string
      stoppedCount: number
    }
  >
  /** Queued runs an operator paused and nobody has continued yet. */
  pausedCount: number
  /** The attempt behind the latest change, if any task has run. */
  latestActivity: {
    lemma: string
    kind: 'generate' | 'retry' | 'regenerate'
    status: GenerationTaskRunDto['status']
  } | null
  runs: GenerationTaskRunDto[]
  retries: GenerationTaskRunDto[]
  createdAt: string
  /** Every attempt created or finished refreshes the Batch; the list is ordered by it. */
  updatedAt: string
  /** Business-calendar day of `updatedAt`, relative to when the list was read. */
  activityDay: GenerationTaskActivityDay
  completedAt: string | null
}

export type ConversationArtifactPurposeProgressDto = {
  code: string
  name: string
  /** Wordbook members of this purpose, including those that reuse approved content. */
  memberCount: number
  reusedCount: number
  succeededCount: number
  activeCount: number
  unfinishedCount: number
}

export type ConversationArtifactBatchDto = {
  id: string
  status: GenerationTaskBatchDto['status']
  schemeId: string
  words: string[]
  model: string
  /** The audio chosen on the confirmation card, per accent; empty when the batch has no audio. */
  audio: Array<{ accent: AudioAccent; kinds: AudioKind[] }>
  purposes: ConversationArtifactPurposeProgressDto[]
}

/** Batches confirmed before the card carry only the on/off switch and the then-fixed American kinds. */
function chosenAudio(
  selection: BatchAudioSelection | null,
  autoTtsEnabled: boolean,
): ConversationArtifactBatchDto['audio'] {
  const effective: BatchAudioSelection = selection ?? {
    enabled: autoTtsEnabled,
    accents: { american: defaultAudioKinds.american },
  }
  if (!effective.enabled) return []
  return (Object.keys(defaultAudioKinds) as AudioAccent[]).flatMap((accent) => {
    const chosen = effective.accents[accent]
    const kinds = chosen
      ? (Object.keys(defaultAudioKinds[accent]) as AudioKind[]).filter((kind) => chosen[kind])
      : []
    return kinds.length ? [{ accent, kinds }] : []
  })
}

/** Each member's word task across every attempt decides its progress, so a successful retry counts as done. */
function purposeProgress(
  groups: ReadonlyArray<{ id: string; code: string; name: string; memberCount: number }>,
  attempts: readonly GenerationTaskAttempt[],
): ConversationArtifactPurposeProgressDto[] {
  const tasks = summarizeGenerationTasks(attempts)
  return groups.map((group) => {
    const groupTasks = tasks.filter((task) => task.key.startsWith(`${group.id}:`))
    const count = (statuses: string[]) =>
      groupTasks.filter((task) => statuses.includes(task.status)).length
    return {
      code: group.code,
      name: group.name,
      memberCount: group.memberCount,
      reusedCount: Math.max(group.memberCount - groupTasks.length, 0),
      succeededCount: count(['succeeded']),
      activeCount: count(['pending', 'running']),
      unfinishedCount: count(['failed', 'cancelled']),
    }
  })
}

/** Read the one initial batch and frozen selection for an approved scheme, including terminal batches. */
export async function getConversationArtifactBatch(
  schemeId: string,
  actor: ContentActor,
): Promise<ConversationArtifactBatchDto | null> {
  const id = z.uuid().parse(schemeId)
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成任务', 'INSUFFICIENT_PERMISSION')
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read`)
    const [row] = await tx
      .select({ batch: generationBatches })
      .from(generationBatches)
      .innerJoin(
        approvedGenerationSchemes,
        eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
      )
      .where(eq(approvedGenerationSchemes.id, id))
      .orderBy(asc(generationBatches.createdAt))
      .limit(1)
    if (!row) return null
    const selectedWords = await tx
      .select({ lemma: words.lemma })
      .from(generationSelectionSnapshotWords)
      .innerJoin(words, eq(words.id, generationSelectionSnapshotWords.wordId))
      .where(
        eq(generationSelectionSnapshotWords.selectionSnapshotId, row.batch.selectionSnapshotId),
      )
      .orderBy(asc(generationSelectionSnapshotWords.position))
    const [activeRun] = await tx
      .select({ status: generationRuns.status })
      .from(generationRuns)
      .where(
        and(
          eq(generationRuns.approvedGenerationSchemeId, id),
          or(
            eq(generationRuns.generationBatchId, row.batch.id),
            sql`${generationRuns.inputSnapshot} #>> '{batch,generationBatchId}' = ${row.batch.id}::text`,
          ),
          inArray(generationRuns.status, ['pending', 'running']),
        ),
      )
      .orderBy(desc(generationRuns.status))
      .limit(1)
    const [groups, runs] = await Promise.all([
      tx
        .select({
          id: generationBatchPurposes.id,
          code: learningPurposes.code,
          name: learningPurposes.name,
          memberCount: generationSelectionSnapshots.wordCount,
        })
        .from(generationBatchPurposes)
        .innerJoin(learningPurposes, eq(learningPurposes.id, generationBatchPurposes.purposeId))
        .innerJoin(
          generationSelectionSnapshots,
          eq(generationSelectionSnapshots.id, generationBatchPurposes.selectionSnapshotId),
        )
        .where(eq(generationBatchPurposes.generationBatchId, row.batch.id))
        .orderBy(asc(generationBatchPurposes.createdAt), asc(generationBatchPurposes.id)),
      tx
        .select({
          id: generationRuns.id,
          batchPurposeId: generationRuns.batchPurposeId,
          wordId: generationRuns.wordId,
          status: generationRuns.status,
          createdAt: generationRuns.createdAt,
          retryOfGenerationRunId: generationRuns.retryOfGenerationRunId,
          operatorNote: generationRuns.operatorNote,
          regenerationKey: generationRuns.regenerationKey,
        })
        .from(generationRuns)
        .where(
          or(
            eq(generationRuns.generationBatchId, row.batch.id),
            eq(generationRuns.originGenerationBatchId, row.batch.id),
          ),
        ),
    ])
    const modelSelection = row.batch.modelSelection
    const provider = typeof modelSelection.provider === 'string' ? modelSelection.provider : ''
    const model = typeof modelSelection.model === 'string' ? modelSelection.model : ''
    const modelVersionId = z.uuid().safeParse(modelSelection.modelVersionId)
    const [modelVersion] = modelVersionId.success
      ? await tx
          .select({
            providerName: generationProviderVersions.displayName,
            modelName: generationModelVersions.displayName,
          })
          .from(generationModelVersions)
          .innerJoin(
            generationProviderVersions,
            eq(generationProviderVersions.id, generationModelVersions.providerVersionId),
          )
          .where(eq(generationModelVersions.id, modelVersionId.data))
          .limit(1)
      : []
    return {
      id: row.batch.id,
      schemeId: id,
      status: activeRun?.status ?? row.batch.status,
      words: selectedWords.map((word) => word.lemma),
      model: modelVersion
        ? `${modelVersion.providerName} · ${modelVersion.modelName}`
        : [provider, model].filter(Boolean).join(' · '),
      audio: chosenAudio(row.batch.audioSelection, row.batch.autoTtsEnabled),
      purposes: purposeProgress(groups, runs),
    }
  })
}

function safeSkippedCount(value: unknown) {
  if (!value || typeof value !== 'object') return 0
  const skipped = (value as Record<string, unknown>).skipped
  return Array.isArray(skipped) ? skipped.length : 0
}

function safeSelectedCount(value: unknown, fallback: number) {
  if (!value || typeof value !== 'object') return fallback
  const selected = (value as Record<string, unknown>).selectedWordCount
  return typeof selected === 'number' && Number.isInteger(selected) && selected >= 0
    ? selected
    : fallback
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function batchConfigurationSummary(
  value: unknown,
): Pick<
  GenerationTaskBatchDto['snapshot'],
  'agentConfigurationHash' | 'agentDefinitionVersion' | 'purposeNames'
> {
  const configuration = objectValue(value)
  const provenance = objectValue(configuration?.provenance)
  const agentConfiguration = objectValue(provenance?.agentConfiguration)
  const definition = objectValue(agentConfiguration?.definition)
  const contentSpec = objectValue(configuration?.contentSpec)
  const purposeNames = Array.isArray(contentSpec?.purposes)
    ? contentSpec.purposes.flatMap((item) => {
        const name = stringValue(objectValue(item)?.name)
        return name ? [name] : []
      })
    : []
  return {
    agentConfigurationHash: stringValue(agentConfiguration?.configurationHash),
    agentDefinitionVersion: stringValue(definition?.version),
    purposeNames,
  }
}

/**
 * Each confirmed purpose with the theme its group froze. A scheme confirmed before themes were
 * frozen falls back to the theme its runs were generated under.
 */
function batchScopes(
  configuration: unknown,
  runs: ReadonlyArray<{ purposeName: string; themeName: string }>,
): ContentScope[] {
  const contentSpec = objectValue(objectValue(configuration)?.contentSpec)
  const purposes = Array.isArray(contentSpec?.purposes) ? contentSpec.purposes : []
  return purposes.flatMap((item) => {
    const purpose = objectValue(item)
    const purposeName = stringValue(purpose?.name)
    if (!purposeName) return []
    const themeName =
      stringValue(objectValue(purpose?.theme)?.name) ??
      runs.find((run) => run.purposeName === purposeName)?.themeName ??
      null
    return [{ purposeName, themeName }]
  })
}

export type GenerationTaskActivity = Record<'text' | 'audio', 'pending' | 'running' | null>

/** Independent of list filters and pages; retries are included through their Run status. */
export async function getGenerationTaskActivity(
  actor: ContentActor,
): Promise<GenerationTaskActivity> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成任务', 'INSUFFICIENT_PERMISSION')
  }
  const [text, audio] = await Promise.all([
    db
      .select({ status: generationRuns.status })
      .from(generationRuns)
      .where(inArray(generationRuns.status, ['pending', 'running']))
      .groupBy(generationRuns.status),
    db
      .select({ status: ttsJobs.status })
      .from(ttsJobs)
      .where(inArray(ttsJobs.status, ['pending', 'running']))
      .groupBy(ttsJobs.status),
  ])
  const activity = (rows: Array<{ status: string }>): GenerationTaskActivity['text'] =>
    rows.some((row) => row.status === 'running') ? 'running' : rows.length ? 'pending' : null
  return { text: activity(text), audio: activity(audio) }
}

export async function getGenerationTaskCenter(
  actor: ContentActor,
  options?: { page: number; batchId?: string; search?: string; status?: TaskCenterQuery['status'] },
): Promise<{
  page: number
  pageSize: number
  total: number
  selectedBatchId: string | null
  selectedBatch: GenerationTaskBatchDto | null
  canWrite: boolean
  canViewTechnicalDetails: boolean
  batches: GenerationTaskBatchDto[]
}> {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成任务', 'INSUFFICIENT_PERMISSION')
  }
  const canViewTechnicalDetails = hasAdminPermission(actor.role, { generationConfig: ['read'] })
  const search = options?.search?.trim()
  const status = options?.status ?? 'all'
  const where = and(
    search
      ? or(
          ilike(approvedGenerationSchemes.title, `%${escapeLike(search)}%`),
          ilike(sql`${generationBatches.id}::text`, `%${escapeLike(search)}%`),
        )
      : undefined,
    status === 'attention'
      ? inArray(generationBatches.status, ['failed', 'partially_succeeded', 'cancelled'])
      : status === 'all'
        ? undefined
        : eq(generationBatches.status, status),
  )
  const [totalRow] = await db
    .select({ total: count() })
    .from(generationBatches)
    .innerJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
    )
    .where(where)
  const total = totalRow?.total ?? 0
  const pageSize = options ? TASK_BATCH_PAGE_SIZE : 100
  const page = Math.max(
    1,
    Math.min(Math.trunc(options?.page || 1), Math.max(1, Math.ceil(total / pageSize))),
  )
  const listedBatchRows = await db
    .select({ batch: generationBatches, scheme: approvedGenerationSchemes })
    .from(generationBatches)
    .innerJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
    )
    .where(where)
    .orderBy(desc(generationBatches.updatedAt), desc(generationBatches.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
  // A bookmarked Batch can be outside the current page/filter. Do not silently open another one.
  const selectedRows =
    options?.batchId && !listedBatchRows.some(({ batch }) => batch.id === options.batchId)
      ? await db
          .select({ batch: generationBatches, scheme: approvedGenerationSchemes })
          .from(generationBatches)
          .innerJoin(
            approvedGenerationSchemes,
            eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
          )
          .where(eq(generationBatches.id, options.batchId))
          .limit(1)
      : []
  const batchRows = [...listedBatchRows, ...selectedRows]
  const batchIds = batchRows.map(({ batch }) => batch.id)
  const selectedBatchId = batchIds.includes(options?.batchId ?? '')
    ? (options?.batchId ?? null)
    : null
  const runRows = batchIds.length
    ? await db
        .select({
          run: generationRuns,
          job: backgroundJobs,
          word: words,
          purposeName: learningPurposes.name,
          purposeId: generationBatchPurposes.purposeId,
          themeId: contentThemes.id,
          themeName: contentThemes.name,
        })
        .from(generationRuns)
        .innerJoin(backgroundJobs, eq(backgroundJobs.generationRunId, generationRuns.id))
        .innerJoin(words, eq(words.id, generationRuns.wordId))
        .innerJoin(
          generationBatchPurposes,
          eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
        )
        .innerJoin(learningPurposes, eq(learningPurposes.id, generationBatchPurposes.purposeId))
        .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
        .where(
          or(
            inArray(generationRuns.generationBatchId, batchIds),
            inArray(generationRuns.originGenerationBatchId, batchIds),
          ),
        )
        .orderBy(asc(generationRuns.createdAt), asc(generationRuns.id))
    : []
  const allRunIds = runRows.map(({ run }) => run.id)
  const [taskRevisionRows, taskAudioRows] = allRunIds.length
    ? await Promise.all([
        db
          .select({
            runId: wordRevisions.generationRunId,
            id: wordRevisions.id,
            number: wordRevisions.revisionNumber,
            status: wordRevisions.status,
          })
          .from(wordRevisions)
          .where(inArray(wordRevisions.generationRunId, allRunIds)),
        db
          .select({ runId: ttsJobs.sourceGenerationRunId, status: ttsJobs.status })
          .from(ttsJobs)
          .where(
            and(
              eq(ttsJobs.trigger, 'automatic'),
              inArray(ttsJobs.sourceGenerationRunId, allRunIds),
            ),
          ),
      ])
    : [[], []]
  const taskQuality = await loadRevisionQuality(taskRevisionRows.map((revision) => revision.id))
  const taskFacts = {
    revisions: new Map(
      taskRevisionRows.flatMap(({ runId, ...revision }) =>
        runId
          ? [[runId, { ...revision, quality: toQualityBadge(taskQuality.get(revision.id)) }]]
          : [],
      ),
    ),
    audio: new Map(
      taskAudioRows.flatMap(({ runId, status }) => (runId ? [[runId, status] as const] : [])),
    ),
  }
  const automaticTtsRows = batchIds.length
    ? await db
        .select({
          batchId: sql<string>`coalesce(${generationRuns.generationBatchId}, ${generationRuns.originGenerationBatchId})`,
          status: ttsJobs.status,
          count: count(),
        })
        .from(ttsJobs)
        .innerJoin(generationRuns, eq(generationRuns.id, ttsJobs.sourceGenerationRunId))
        .where(
          and(
            eq(ttsJobs.trigger, 'automatic'),
            or(
              inArray(generationRuns.generationBatchId, batchIds),
              inArray(generationRuns.originGenerationBatchId, batchIds),
            ),
          ),
        )
        .groupBy(
          sql`coalesce(${generationRuns.generationBatchId}, ${generationRuns.originGenerationBatchId})`,
          ttsJobs.status,
        )
    : []
  const automaticTtsCounts = new Map<string, GenerationTaskBatchDto['automaticTts']['counts']>()
  for (const row of automaticTtsRows) {
    const counts = automaticTtsCounts.get(row.batchId) ?? {
      pending: 0,
      running: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    }
    counts[row.status] = row.count
    automaticTtsCounts.set(row.batchId, counts)
  }
  const batchByRun = new Map(
    runRows.map(({ run }) => [run.id, run.originGenerationBatchId] as const),
  )
  const detailRows = options
    ? runRows.filter(({ run }) => batchByRun.get(run.id) === selectedBatchId)
    : runRows
  const runIds = detailRows.map(({ run }) => run.id)
  const [stageRows, callRows, revisionRows, diagnosedCallRows] = runIds.length
    ? await Promise.all([
        db
          .select()
          .from(generationRunStages)
          .where(inArray(generationRunStages.generationRunId, runIds))
          .orderBy(asc(generationRunStages.createdAt)),
        db
          .select()
          .from(generationProviderCalls)
          .where(inArray(generationProviderCalls.generationRunId, runIds))
          .orderBy(asc(generationProviderCalls.startedAt)),
        db.select().from(wordRevisions).where(inArray(wordRevisions.generationRunId, runIds)),
        db
          .select({ callId: generationProviderCallDiagnostics.callId })
          .from(generationProviderCallDiagnostics)
          .innerJoin(
            generationProviderCalls,
            eq(generationProviderCalls.id, generationProviderCallDiagnostics.callId),
          )
          .where(inArray(generationProviderCalls.generationRunId, runIds)),
      ])
    : [[], [], [], []]
  const diagnosedCallIds = new Set(diagnosedCallRows.map((row) => row.callId))
  // A succeeded Stage keeps the accepted output, shown with the Run's last call.
  const lastCallByRun = new Map(callRows.map((call) => [call.generationRunId, call.id]))
  for (const stage of stageRows) {
    const lastCallId = lastCallByRun.get(stage.generationRunId)
    if (stage.status === 'succeeded' && stage.output && lastCallId) diagnosedCallIds.add(lastCallId)
  }
  const runsByBatch = new Map<string, GenerationTaskRunDto[]>()
  const retriesByBatch = new Map<string, GenerationTaskRunDto[]>()
  const stagesByRun = groupByRun(stageRows)
  const callsByRun = groupByRun(callRows)
  const revisionByRun = new Map(
    revisionRows.map((revision) => [revision.generationRunId, revision]),
  )
  const runQuality = await loadRevisionQuality(revisionRows.map((revision) => revision.id))
  for (const { run, job, word, purposeName, purposeId, themeId, themeName } of detailRows) {
    const groupId = batchByRun.get(run.id)
    if (!groupId) continue
    const revision = revisionByRun.get(run.id)
    const target = run.generationBatchId ? runsByBatch : retriesByBatch
    const values = target.get(groupId) ?? []
    const frozenInput = objectValue(run.inputSnapshot)
    const frozenExecution = objectValue(frozenInput?.execution)
    const frozenRoute = objectValue(objectValue(frozenInput?.routingSnapshot)?.content)
    const modelVersionId = z.uuid().safeParse(frozenExecution?.modelVersionId)
    values.push({
      runId: run.id,
      retryOfRunId: run.retryOfGenerationRunId,
      attemptKind: attemptKind(run),
      operatorNote: run.operatorNote,
      model:
        canViewTechnicalDetails && modelVersionId.success && frozenRoute
          ? {
              provider: stringValue(frozenRoute.provider) ?? '',
              model: stringValue(frozenRoute.model) ?? '',
              modelVersionId: modelVersionId.data,
            }
          : null,
      wordId: run.wordId,
      lemma: word.lemma,
      purposeName,
      purposeId,
      themeId,
      themeName,
      status: run.status,
      job: {
        id: canViewTechnicalDetails ? job.id : '',
        status: job.status,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        availableAt: job.availableAt.toISOString(),
        lockedAt: canViewTechnicalDetails ? (job.lockedAt?.toISOString() ?? null) : null,
        lockedBy: canViewTechnicalDetails ? job.lockedBy : null,
        lastError: canViewTechnicalDetails ? job.lastError : null,
      },
      stages: canViewTechnicalDetails
        ? (stagesByRun.get(run.id) ?? []).map((stage) => ({
            name: stage.stage,
            status: stage.status,
            repairCount: stage.repairCount,
            outputHash: stage.outputHash,
            lastError: stage.lastError,
          }))
        : [],
      calls: canViewTechnicalDetails
        ? (callsByRun.get(run.id) ?? []).flatMap((call) =>
            call.stage
              ? [
                  {
                    id: call.id,
                    stage: call.stage,
                    operation: call.operation,
                    status: call.status,
                    provider: call.provider,
                    model: call.model,
                    supplierRequestId: call.supplierRequestId,
                    inputTokens: call.inputTokens,
                    outputTokens: call.outputTokens,
                    cacheTokens: call.cacheTokens,
                    costMicros: call.costMicros,
                    costCurrency: call.costCurrency,
                    costSource: call.costSource,
                    latencyMs: call.latencyMs,
                    errorCategory: call.errorCategory,
                    errorRetryable: call.errorRetryable,
                    renderedPromptHash: call.renderedPromptHash,
                    hasDiagnostics: diagnosedCallIds.has(call.id),
                  },
                ]
              : [],
          )
        : [],
      revision: revision
        ? {
            id: revision.id,
            number: revision.revisionNumber,
            status: revision.status,
            quality: toQualityBadge(runQuality.get(revision.id)),
          }
        : null,
      inputSchemaVersion: canViewTechnicalDetails ? run.inputSchemaVersion : '',
      inputHash: canViewTechnicalDetails ? run.inputHash : '',
      schemeHash: canViewTechnicalDetails ? run.schemeHash : '',
      lastError: canViewTechnicalDetails ? run.lastError : null,
      failureReasons: run.status === 'failed' ? validationFailureReasons(run.lastError) : [],
      stoppedByRepetition: isRepetitionStopped(run),
      stoppedByOutput: isOutputStopped(run),
      waitingForProvider:
        run.status === 'pending' && run.lastError?.code === 'PROVIDER_UNREACHABLE',
      createdAt: run.createdAt.toISOString(),
      startedAt: run.startedAt?.toISOString() ?? null,
      completedAt: run.completedAt?.toISOString() ?? null,
    })
    target.set(groupId, values)
  }
  const today = businessDate(new Date())
  const mapped = batchRows.map(({ batch, scheme }): GenerationTaskBatchDto => {
    const runs = runsByBatch.get(batch.id) ?? []
    const originalRuns = runRows.filter(({ run }) => run.generationBatchId === batch.id)
    const attemptRows = runRows.filter(
      ({ run }) => (run.generationBatchId ?? run.originGenerationBatchId) === batch.id,
    )
    const attempts = attemptRows.map(({ run }) => taskAttempt(run))
    const taskKeys = new Set(originalRuns.map(({ run }) => `${run.batchPurposeId}:${run.wordId}`))
    const tasks = summarizeGenerationTasks(attempts).filter((task) => taskKeys.has(task.key))
    const wordTasks = wordTaskSummaries(tasks, attemptRows, taskFacts)
    const latestRow = attemptRows.reduce<(typeof attemptRows)[number] | undefined>(
      (latest, row) =>
        !latest || row.run.updatedAt.getTime() > latest.run.updatedAt.getTime() ? row : latest,
      undefined,
    )
    const skipped = safeSkippedCount(batch.preflight)
    const wordCount = safeSelectedCount(
      batch.preflight,
      new Set(originalRuns.map(({ run }) => run.wordId)).size + skipped,
    )
    const configurationSummary = batchConfigurationSummary(scheme.configuration)
    const ttsExecution = objectValue(batch.ttsExecutionSnapshot)
    const ttsProvider = objectValue(ttsExecution?.provider)
    const ttsVoices = Array.isArray(ttsExecution?.voices) ? ttsExecution.voices : []
    const frozenVoiceCodes = ttsVoices.flatMap((voice) => {
      const code = stringValue(objectValue(voice)?.voiceCode)
      return code ? [code] : []
    })
    const legacyVoiceCode = stringValue(ttsProvider?.voiceCode)
    return {
      id: batch.id,
      status: batch.status,
      approvedSchemeId: scheme.id,
      schemeName: scheme.title,
      schemeHash: canViewTechnicalDetails ? scheme.schemeHash : '',
      wordCount,
      purposeNames: configurationSummary.purposeNames,
      scopes: batchScopes(scheme.configuration, attemptRows),
      model:
        canViewTechnicalDetails && batch.modelSelection && typeof batch.modelSelection === 'object'
          ? {
              provider: String(batch.modelSelection.provider ?? ''),
              model: String(batch.modelSelection.model ?? ''),
              modelVersionId:
                typeof batch.modelSelection.modelVersionId === 'string'
                  ? batch.modelSelection.modelVersionId
                  : null,
            }
          : { provider: '', model: '', modelVersionId: null },
      automaticTts: {
        enabled: batch.audioSelection?.enabled ?? batch.autoTtsEnabled,
        // Provider and voice codes are technical details, trimmed like the model selection.
        providerCode:
          canViewTechnicalDetails && (batch.audioSelection?.enabled ?? batch.autoTtsEnabled)
            ? stringValue(ttsProvider?.providerCode)
            : null,
        voiceCodes:
          canViewTechnicalDetails && (batch.audioSelection?.enabled ?? batch.autoTtsEnabled)
            ? frozenVoiceCodes.length > 0
              ? frozenVoiceCodes
              : legacyVoiceCode
                ? [legacyVoiceCode]
                : []
            : [],
        counts: automaticTtsCounts.get(batch.id) ?? {
          pending: 0,
          running: 0,
          succeeded: 0,
          failed: 0,
          cancelled: 0,
        },
      },
      snapshot: canViewTechnicalDetails
        ? {
            approvedSchemeSchemaVersion: scheme.schemaVersion,
            selectionSnapshotId: batch.selectionSnapshotId,
            modelSelectionHash: batch.modelSelectionHash,
            ...configurationSummary,
          }
        : {
            approvedSchemeSchemaVersion: '',
            selectionSnapshotId: '',
            modelSelectionHash: '',
            agentConfigurationHash: null,
            agentDefinitionVersion: null,
            purposeNames: [],
          },
      counts: deriveProductionBatchCounts({
        // A task is one initial Run/Job, not one unique word or a reused/skipped selection.
        // Retries and regenerations are further attempts of the same task, not new tasks.
        selectedWordCount: originalRuns.length,
        skippedWordCount: 0,
        runStatuses: tasks.map((task) => task.status),
      }),
      attempts: {
        ...countGenerationAttempts(attempts),
        regenerationFailures: tasks.filter((task) => task.latestRegenerationFailed).length,
      },
      tasks: wordTasks,
      taskSummary: {
        total: wordTasks.length,
        lowQuality: wordTasks.filter((task) => {
          const grade = task.revision?.quality?.grade
          return grade !== undefined && isLowQualityGrade(grade)
        }).length,
        purposeCount: new Set(wordTasks.map((task) => task.purposeName)).size,
      },
      repetitionStops: summarizeRepetitionStops(
        attemptRows.map(({ run }) => ({
          id: run.id,
          status: run.status,
          lastError: run.lastError,
          retryOfGenerationRunId: run.retryOfGenerationRunId,
          batchPurposeId: run.batchPurposeId,
        })),
      ).flatMap((summary) => {
        const row = attemptRows.find(({ run }) => run.batchPurposeId === summary.batchPurposeId)
        return summary.continued || !row
          ? []
          : [
              {
                batchPurposeId: summary.batchPurposeId,
                purposeName: row.purposeName,
                themeName: row.themeName,
                signal: summary.stop.signal,
                value: summary.stop.value,
                ...(summary.stop.signal === 'proper-noun' ? { word: summary.stop.word } : {}),
                stoppedCount: summary.stoppedCount,
              },
            ]
      }),
      outputStops: summarizeOutputStops(attemptRows.map(({ run }) => run)).flatMap((summary) => {
        const row = attemptRows.find(({ run }) => run.batchPurposeId === summary.batchPurposeId)
        return row
          ? [
              {
                ...summary.stop,
                batchPurposeId: summary.batchPurposeId,
                purposeName: row.purposeName,
                themeName: row.themeName,
                stoppedCount: summary.stoppedCount,
              },
            ]
          : []
      }),
      pausedCount: countPausedRuns(attemptRows.map(({ run }) => run)),
      latestActivity: latestRow
        ? {
            lemma: latestRow.word.lemma,
            kind: attemptKind(latestRow.run),
            status: latestRow.run.status,
          }
        : null,
      runs,
      retries: retriesByBatch.get(batch.id) ?? [],
      createdAt: batch.createdAt.toISOString(),
      updatedAt: batch.updatedAt.toISOString(),
      activityDay: activityDay(businessDate(batch.updatedAt), today),
      completedAt: batch.completedAt?.toISOString() ?? null,
    }
  })
  const listedIds = new Set(listedBatchRows.map(({ batch }) => batch.id))
  return {
    page,
    pageSize,
    total,
    selectedBatchId,
    selectedBatch: mapped.find((batch) => batch.id === selectedBatchId) ?? null,
    canWrite: hasAdminPermission(actor.role, { generationConfig: ['write'] }),
    canViewTechnicalDetails,
    // Collapsed rows only preview their tasks; shipping every task of every listed Batch made
    // the task center page several megabytes.
    batches: mapped
      .filter((batch) => listedIds.has(batch.id))
      .map((batch) =>
        batch.id === selectedBatchId
          ? batch
          : { ...batch, tasks: batch.tasks.slice(0, BATCH_TASK_PREVIEW) },
      ),
  }
}

function attemptKind(run: typeof generationRuns.$inferSelect) {
  if (isRegenerationAttempt(run)) return 'regenerate' as const
  return run.retryOfGenerationRunId ? ('retry' as const) : ('generate' as const)
}

function activityDay(day: string, today: string): GenerationTaskActivityDay {
  if (day >= today) return 'today'
  if (day === addCalendarDays(today, -1)) return 'yesterday'
  return day > addCalendarDays(today, -7) ? 'recent' : 'earlier'
}

function wordTaskSummaries(
  tasks: ReturnType<typeof summarizeGenerationTasks>,
  rows: ReadonlyArray<{
    run: typeof generationRuns.$inferSelect
    word: typeof words.$inferSelect
    purposeName: string
    purposeId?: string
    themeId?: string
    themeName?: string
  }>,
  facts: {
    revisions: ReadonlyMap<string, NonNullable<GenerationTaskRunDto['revision']>>
    audio: ReadonlyMap<string, GenerationTaskRunDto['status']>
  },
): GenerationTaskWordTaskDto[] {
  return tasks
    .flatMap((task) => {
      const chain = rows.filter(({ run }) => `${run.batchPurposeId}:${run.wordId}` === task.key)
      const [first] = chain
      if (!first) return []
      const newestFirst = [...chain].sort(
        (left, right) => right.run.createdAt.getTime() - left.run.createdAt.getTime(),
      )
      const latest = newestFirst[0]?.run
      const drafted = newestFirst.find(({ run }) => facts.revisions.has(run.id))?.run
      const kinds = chain.map(({ run }) => attemptKind(run))
      const updatedAt = Math.max(...chain.map(({ run }) => run.updatedAt.getTime()))
      return [
        {
          key: task.key,
          wordId: first.run.wordId,
          lemma: first.word.lemma,
          purposeName: first.purposeName,
          purposeId: first.purposeId,
          themeId: first.themeId,
          themeName: first.themeName,
          status: task.status,
          revision: drafted ? (facts.revisions.get(drafted.id) ?? null) : null,
          failureReason:
            latest?.status === 'failed'
              ? (validationFailureReasons(latest.lastError)[0] ?? null)
              : null,
          durationMs:
            latest?.startedAt && latest.completedAt
              ? latest.completedAt.getTime() - latest.startedAt.getTime()
              : null,
          audioStatus: drafted ? (facts.audio.get(drafted.id) ?? null) : null,
          retries: kinds.filter((kind) => kind === 'retry').length,
          regenerations: kinds.filter((kind) => kind === 'regenerate').length,
          latestRegenerationFailed: task.latestRegenerationFailed,
          createdAt: (latest ?? first.run).createdAt.toISOString(),
          updatedAt: new Date(updatedAt).toISOString(),
        },
      ]
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function taskAttempt(run: typeof generationRuns.$inferSelect): GenerationTaskAttempt {
  return {
    id: run.id,
    batchPurposeId: run.batchPurposeId,
    wordId: run.wordId,
    status: run.status,
    createdAt: run.createdAt,
    retryOfGenerationRunId: run.retryOfGenerationRunId,
    operatorNote: run.operatorNote,
    regenerationKey: run.regenerationKey,
  }
}

function groupByRun<T extends { generationRunId: string | null }>(rows: T[]) {
  const groups = new Map<string | null, T[]>()
  for (const row of rows) {
    const group = groups.get(row.generationRunId) ?? []
    group.push(row)
    groups.set(row.generationRunId, group)
  }
  return groups
}

/** Active conversation batches, including retries linked by their frozen batch identity. */
export async function getConversationTaskSummary(conversationId: string, actor: ContentActor) {
  const id = z.uuid().parse(conversationId)
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看生成任务', 'INSUFFICIENT_PERMISSION')
  }
  const hasRun = (status: 'pending' | 'running') => sql<boolean>`exists (
    select 1 from ${generationRuns} r
    where r.approved_generation_scheme_id = ${generationBatches.approvedGenerationSchemeId}
      and r.status = ${status}
      and (
        r.generation_batch_id = ${generationBatches.id}
        or (r.generation_batch_id is null
          and r.input_snapshot #>> '{batch,generationBatchId}' = ${generationBatches.id}::text)
      )
  )`
  const running = hasRun('running')
  const pending = hasRun('pending')
  const where = and(
    eq(approvedGenerationSchemes.conversationId, id),
    or(inArray(generationBatches.status, ['pending', 'running']), running, pending),
  )
  return db.transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read`)
    const [totalRow] = await tx
      .select({ total: count() })
      .from(generationBatches)
      .innerJoin(
        approvedGenerationSchemes,
        eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
      )
      .where(where)
    const batches = await tx
      .select({
        id: generationBatches.id,
        schemeName: approvedGenerationSchemes.title,
        status: sql<string>`case when ${running} then 'running'
          when ${pending} then 'pending' else ${generationBatches.status}::text end`,
      })
      .from(generationBatches)
      .innerJoin(
        approvedGenerationSchemes,
        eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
      )
      .where(where)
      .orderBy(desc(generationBatches.createdAt), desc(generationBatches.id))
      .limit(10)
    return conversationTaskSummarySchema.parse({ total: totalRow?.total ?? 0, batches })
  })
}
