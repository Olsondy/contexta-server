import { and, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  approvedGenerationSchemes,
  audioAssets,
  contentThemes,
  generationBatches,
  generationBatchPurposes,
  generationRuns,
  learningPurposes,
  revisionAudioBindings,
  ttsJobItems,
  ttsJobs,
  ttsProviderCalls,
  ttsProviderVersions,
  wordPronunciationBindings,
  wordRevisions,
  words,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { ttsContentSlotLabels } from '@/modules/content/generation/tts-capabilities'
import {
  loadRevisionContentPackage,
  loadRevisionContentPackages,
} from '@/modules/content/revision-content-service'
import { type ContentActor, ContentServiceError } from '@/modules/content/service-contracts'
import type { ObjectStorageProvider } from '@/modules/object-storage'
import { britishPronunciationExpected } from '@/modules/system-parameters/service'
import { expectedTtsCapability } from './batch-audio-selection'
import {
  batchOfJob,
  loadTtsBatchLastRevisions,
  loadTtsBatchSummaries,
  loadTtsBatchWords,
} from './batch-query'
import type {
  RevisionTtsState,
  TtsJobBatchSummary,
  TtsJobDetail,
  TtsJobListItem,
  TtsJobStatus,
  TtsJobSummary,
  TtsJobWord,
  WordPronunciationAudio,
} from './contracts'
import { loadQuestionContextRevisions, loadTtsDeliveryReadiness } from './delivery-readiness'
import { presentTtsFailure } from './failure-presentation'
import { resolvedFailedItems, resolvedPrerequisiteFailures } from './failure-resolution'
import { ttsItemLabel } from './item-labels'
import { extractTtsSourceInputs } from './source-inputs'
import { type AudioTaskGroup, loadAudioTaskGroups, loadAudioTaskIndex } from './task-groups'
import { audioTaskActivityDay } from './task-presentation'
import {
  loadCurrentPronunciations,
  loadDefaultPronunciations,
  pronunciationReading,
  pronunciationSlot,
} from './word-pronunciation'

function jobExecutionSummary(row: {
  execution: TtsJobSummary['execution']
  providerName: string | null
  lastError: string | null
  failureCode: string | null
  recoveredRevisionId: string | null
  retriedByJobId: string | null
  failureResolved: boolean
}) {
  const execution = row.execution
  return {
    execution,
    providerName: row.providerName,
    failureResolved: row.failureResolved,
    providerCode: execution?.provider.providerCode ?? '',
    voiceCode: !execution
      ? ''
      : execution.schemaVersion === 'tts-execution-snapshot.v1'
        ? execution.provider.voiceCode
        : execution.voices.map((voice) => voice.voiceCode).join(' / '),
    failureReason: row.failureCode ? row.lastError : null,
    recoveredRevisionId: row.recoveredRevisionId,
    retriedByJobId: row.retriedByJobId,
    retryBlockedReason: row.failureResolved
      ? '音频已补齐'
      : row.retriedByJobId
        ? '已创建重试任务'
        : !execution && !row.recoveredRevisionId
          ? '请先重试内容'
          : null,
  }
}

const slotLabels = ttsContentSlotLabels

const deliveryErrors = {
  audio_asset_invalid: '音频资产记录不完整，请重新生成或导入',
  audio_object_missing: '对象存储中找不到该音频，请重新生成或导入',
  audio_object_invalid: '音频文件完整性校验失败，请重新生成或导入',
  audio_storage_unavailable: '对象存储暂时不可用，请稍后重试',
} as const

function assertRead(actor: ContentActor): void {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看内容音频', 'INSUFFICIENT_PERMISSION')
  }
}

const HEADLINE_JOB_WORDS = 3

const jobWordColumns = {
  revisionId: wordRevisions.id,
  revisionNumber: wordRevisions.revisionNumber,
  revisionStatus: wordRevisions.status,
  wordId: words.id,
  lemma: words.lemma,
  purposeName: learningPurposes.name,
  themeName: contentThemes.name,
}

/** The content versions each job's items belong to, in lemma order, keyed by job. */
async function loadTtsJobWords(
  jobIds: string[],
): Promise<Map<string, { words: TtsJobWord[]; wordCount: number }>> {
  const byJob = new Map<string, { words: TtsJobWord[]; wordCount: number }>()
  if (jobIds.length === 0) return byJob
  const rows = await db
    .selectDistinct({ jobId: ttsJobItems.ttsJobId, ...jobWordColumns })
    .from(ttsJobItems)
    .leftJoin(wordRevisions, eq(wordRevisions.id, ttsJobItems.wordRevisionId))
    .innerJoin(words, eq(words.id, sql`coalesce(${ttsJobItems.wordId}, ${wordRevisions.wordId})`))
    .leftJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
    .leftJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
    .where(inArray(ttsJobItems.ttsJobId, jobIds))
    .orderBy(words.lemma, learningPurposes.name)
  for (const { jobId, ...word } of rows) {
    const current = byJob.get(jobId) ?? { words: [], wordCount: 0 }
    byJob.set(jobId, {
      wordCount: current.wordCount + 1,
      words:
        current.words.length < HEADLINE_JOB_WORDS
          ? [
              ...current.words,
              { ...word, purposeName: word.purposeName ?? '', themeName: word.themeName ?? '' },
            ]
          : current.words,
    })
  }
  const failures = await db
    .select({
      jobId: ttsJobs.id,
      revisionId: ttsJobs.targetRevisionId,
      revisionNumber: wordRevisions.revisionNumber,
      revisionStatus: wordRevisions.status,
      wordId: words.id,
      lemma: words.lemma,
      purposeName: learningPurposes.name,
      themeName: contentThemes.name,
    })
    .from(ttsJobs)
    .leftJoin(wordRevisions, eq(wordRevisions.id, ttsJobs.targetRevisionId))
    .innerJoin(generationRuns, eq(generationRuns.id, ttsJobs.sourceGenerationRunId))
    .innerJoin(words, eq(words.id, generationRuns.wordId))
    .innerJoin(
      generationBatchPurposes,
      eq(generationBatchPurposes.id, generationRuns.batchPurposeId),
    )
    .innerJoin(learningPurposes, eq(learningPurposes.id, generationBatchPurposes.purposeId))
    .innerJoin(contentThemes, eq(contentThemes.id, generationBatchPurposes.themeId))
    .where(and(inArray(ttsJobs.id, jobIds), isNull(ttsJobs.executionSnapshot)))
  for (const { jobId, ...word } of failures) {
    if (!byJob.has(jobId)) byJob.set(jobId, { words: [word], wordCount: 1 })
  }
  return byJob
}

/**
 * Every audio item of one job, failures first, then in the job's own order. `targetIds` keeps the
 * items of one task: its content version, its word's pronunciation, or both.
 */
async function getTtsExecutionDetail(
  actor: ContentActor,
  jobId: string,
  targetIds?: string[],
): Promise<TtsJobDetail | null> {
  assertRead(actor)
  const summary = await getTtsJobSummary(jobId)
  if (!summary) return null
  const [jobWords, items] = await Promise.all([
    loadTtsJobWords([jobId]),
    db
      .select({
        id: ttsJobItems.id,
        ...jobWordColumns,
        slotKey: ttsJobItems.slotKey,
        slotInstanceKey: ttsJobItems.slotInstanceKey,
        startedAt:
          sql<Date | null>`coalesce((select min(call.started_at) from ${ttsProviderCalls} call where call.tts_job_item_id = ${ttsJobItems.id}), ${ttsJobItems.startedAt})`.mapWith(
            ttsJobItems.startedAt,
          ),
        contentRef: ttsJobItems.contentRef,
        accent: ttsJobItems.accent,
        status: ttsJobItems.status,
        errorCode: ttsJobItems.errorCode,
        lastError: ttsJobItems.lastError,
        completedAt: ttsJobItems.completedAt,
      })
      .from(ttsJobItems)
      .leftJoin(wordRevisions, eq(wordRevisions.id, ttsJobItems.wordRevisionId))
      .innerJoin(words, eq(words.id, sql`coalesce(${ttsJobItems.wordId}, ${wordRevisions.wordId})`))
      .leftJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
      .leftJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
      .where(
        and(
          eq(ttsJobItems.ttsJobId, jobId),
          targetIds
            ? or(
                inArray(ttsJobItems.wordRevisionId, targetIds),
                inArray(ttsJobItems.wordId, targetIds),
              )
            : undefined,
        ),
      )
      .orderBy(
        sql`case ${ttsJobItems.status} when 'failed' then 0 else 1 end`,
        ttsJobItems.position,
      ),
  ])
  return {
    job: {
      ...summary,
      words: targetIds
        ? items.length
          ? [
              ...new Map(
                items.map((item) => [
                  item.revisionId ?? item.wordId,
                  {
                    revisionId: item.revisionId,
                    revisionNumber: item.revisionNumber,
                    revisionStatus: item.revisionStatus,
                    wordId: item.wordId,
                    lemma: item.lemma,
                    purposeName: item.purposeName ?? '',
                    themeName: item.themeName ?? '',
                  },
                ]),
              ).values(),
            ]
          : (jobWords.get(jobId)?.words ?? []).filter((word) =>
              targetIds.includes(word.revisionId ?? word.wordId),
            )
        : (jobWords.get(jobId)?.words ?? []),
      wordCount: targetIds ? 1 : (jobWords.get(jobId)?.wordCount ?? 0),
      ...(targetIds
        ? {
            itemCount: items.length,
            succeededCount: items.filter((item) => item.status === 'succeeded').length,
            failedCount: items.filter((item) => item.status === 'failed').length,
            pendingCount: items.filter((item) => item.status === 'pending').length,
            runningCount: items.filter((item) => item.status === 'running').length,
            cancelledCount: items.filter((item) => item.status === 'cancelled').length,
            // One word of a batch job runs from its first item to its last, not the whole job.
            ...(summary.batchId ? wordSpan(items) : {}),
          }
        : {}),
    },
    items: items.map(({ slotKey, contentRef, accent, errorCode, lastError, ...item }) => ({
      ...item,
      purposeName: item.purposeName ?? '',
      themeName: item.themeName ?? '',
      status: item.status as TtsJobStatus,
      label: ttsItemLabel({ slotKey, contentRef, accent }),
      error:
        item.status === 'failed'
          ? (presentTtsFailure(errorCode, lastError) ?? errorCode ?? '生成失败')
          : null,
    })),
  }
}

function wordSpan(
  items: Array<{ status: string; startedAt: Date | null; completedAt: Date | null }>,
): { startedAt: Date | null; completedAt: Date | null } {
  const starts = items.flatMap((item) => (item.startedAt ? [item.startedAt.getTime()] : []))
  const active = items.some((item) => item.status === 'pending' || item.status === 'running')
  const ends = items.flatMap((item) => (item.completedAt ? [item.completedAt.getTime()] : []))
  return {
    startedAt: starts.length ? new Date(Math.min(...starts)) : null,
    completedAt: !active && ends.length ? new Date(Math.max(...ends)) : null,
  }
}

export async function getTtsJobDetail(
  actor: ContentActor,
  jobId: string,
  revisionId?: string,
): Promise<TtsJobDetail | null> {
  assertRead(actor)
  // A batch's task spans many words; one of its jobs opens per word, or as it ran without one.
  const batchId = await batchOfJob(jobId)
  if (batchId && !revisionId) return getTtsExecutionDetail(actor, jobId)
  const groups = (
    await loadAudioTaskGroups(
      db,
      batchId
        ? { batchId, taskKeys: [`revision:${revisionId}`, `word:${revisionId}`] }
        : { taskKeys: await taskKeysOfJob(jobId) },
    )
  ).filter(
    (group) =>
      group.jobIds.includes(jobId) &&
      (!revisionId || (group.revisionId ?? group.wordId) === revisionId),
  )
  if (!groups.length) return null
  if (!revisionId && groups.length > 1) return getTtsExecutionDetail(actor, jobId)
  const group = groups[0]
  if (!group) return null
  const attempts: TtsJobDetail[] = []
  const taskWords = (await loadAudioTaskWords([group])).get(group.key) ?? []
  const taskWordId = group.wordId ?? taskWords[0]?.wordId
  // Keep database fan-out bounded; a drawer reads only the selected content version.
  for (const id of group.jobIds) {
    const targetIds = [
      ...(group.revisionId ? [group.revisionId] : []),
      ...(taskWordId && group.pronunciationJobIds.includes(id) ? [taskWordId] : []),
    ]
    const detail = await getTtsExecutionDetail(actor, id, targetIds.length ? targetIds : undefined)
    if (detail) attempts.push(detail)
  }
  const latest = attempts[0]
  if (!latest) return null
  return { job: audioTaskSummary(group, latest.job, taskWords), items: latest.items, attempts }
}

/**
 * Every task key a job may belong to: its word pronunciation can be part of any content version of
 * that word, and replacements are separate tasks. Callers keep the groups that contain the job.
 */
async function taskKeysOfJob(jobId: string): Promise<string[]> {
  const rows = await db.execute<{ task_key: string }>(sql`
    select distinct case when item.word_id is not null then 'word:' || item.word_id::text
      else 'revision:' || item.word_revision_id::text end as task_key
    from tts_job_items item where item.tts_job_id = ${jobId}
    union
    select 'revision:' || revision.id::text
    from tts_job_items item join word_revisions revision on revision.word_id = item.word_id
    where item.tts_job_id = ${jobId}
    union
    select case when job.target_revision_id is not null then 'revision:' || job.target_revision_id::text
      else 'task:' || coalesce(job.root_generation_run_id, job.source_generation_run_id, job.id)::text end
    from tts_jobs job
    where job.id = ${jobId} and not exists (select 1 from tts_job_items item where item.tts_job_id = job.id)
  `)
  return rows.flatMap((row) => [row.task_key, `${row.task_key}:replace`])
}

export async function listRecentTtsJobs(
  actor: ContentActor,
  options: {
    page: number
    search: string
    status: TtsJobStatus | 'all' | 'attention'
    trigger: TtsJobSummary['trigger'] | 'all'
  },
): Promise<{ items: TtsJobListItem[]; page: number; total: number; pageSize: number }> {
  assertRead(actor)
  const pageSize = 20
  // Filter, search and order in SQL, then build only the tasks on this page (#174).
  const matching = await loadAudioTaskIndex(options)
  const total = matching.length
  const page = Math.max(1, Math.min(options.page, Math.max(1, Math.ceil(total / pageSize))))
  const shown = await loadAudioTaskGroups(db, {
    taskKeys: matching.slice((page - 1) * pageSize, page * pageSize),
  })
  return { items: await audioTaskListItems(shown, { lastWords: true }), page, total, pageSize }
}

/** The revisions of one bulk operation as per-version rows, the way the task center pages them. */
export async function listTtsBatchVersions(
  actor: ContentActor,
  batchId: string,
  options: { page: number; search: string; status: TtsJobStatus | 'all' },
): Promise<{ items: TtsJobListItem[]; page: number; total: number; pageSize: number }> {
  assertRead(actor)
  const pageSize = 20
  const matching = await loadAudioTaskIndex({ ...options, trigger: 'all', batchId })
  const total = matching.length
  const page = Math.max(1, Math.min(options.page, Math.max(1, Math.ceil(total / pageSize))))
  const shown = await loadAudioTaskGroups(db, {
    batchId,
    taskKeys: matching.slice((page - 1) * pageSize, page * pageSize),
  })
  return { items: await audioTaskListItems(shown), page, total, pageSize }
}

/** One bulk operation as its task center row, or null when there is no such batch. */
export async function getTtsBatch(
  actor: ContentActor,
  batchId: string,
): Promise<TtsJobListItem | null> {
  assertRead(actor)
  if (!z.uuid().safeParse(batchId).success) return null
  const [item] = await audioTaskListItems(
    await loadAudioTaskGroups(db, { taskKeys: [`batch:${batchId}`] }),
  )
  return item ?? null
}

async function audioTaskListItems(
  groups: AudioTaskGroup[],
  options: { lastWords?: boolean } = {},
): Promise<TtsJobListItem[]> {
  const batchIds = groups.flatMap((group) => (group.batchId ? [group.batchId] : []))
  const [taskWords, batches, jobSummaries, lastWords, schemeNames] = await Promise.all([
    loadAudioTaskWords(groups),
    loadTtsBatchSummaries(groups),
    loadTtsJobSummaries([...new Set(groups.map((group) => group.latestJobId))]),
    options.lastWords ? loadTtsBatchLastWords(batchIds) : new Map<string, TtsJobListItem>(),
    loadAutomaticSchemeNames(
      groups.flatMap((group) =>
        group.trigger === 'automatic' && !group.batchId ? [group.firstJobId] : [],
      ),
    ),
  ])
  const summaries = new Map(jobSummaries.map((summary) => [summary.id, summary]))
  return groups.flatMap((group) => {
    const summary = summaries.get(group.latestJobId)
    if (!summary) return []
    const found = group.batchId ? batches.get(group.batchId) : undefined
    const batch =
      found && group.batchId ? { ...found, lastWord: lastWords.get(group.batchId) ?? null } : found
    const job = audioTaskSummary(group, summary, taskWords.get(group.key) ?? [], batch)
    const schemeName = schemeNames.get(group.firstJobId)
    return [
      { ...job, ...(schemeName ? { schemeName } : {}), activityDay: audioTaskActivityDay(job) },
    ]
  })
}

/**
 * The scheme whose content generation an automatic audio task followed, keyed by its first job.
 * A retried generation run keeps the batch it came from as its origin.
 */
async function loadAutomaticSchemeNames(jobIds: readonly string[]): Promise<Map<string, string>> {
  if (jobIds.length === 0) return new Map()
  const rows = await db
    .select({ jobId: ttsJobs.id, schemeName: approvedGenerationSchemes.title })
    .from(ttsJobs)
    .innerJoin(
      generationRuns,
      eq(
        generationRuns.id,
        sql`coalesce(${ttsJobs.sourceGenerationRunId}, ${ttsJobs.rootGenerationRunId})`,
      ),
    )
    .innerJoin(
      generationBatches,
      eq(
        generationBatches.id,
        sql`coalesce(${generationRuns.generationBatchId}, ${generationRuns.originGenerationBatchId})`,
      ),
    )
    .innerJoin(
      approvedGenerationSchemes,
      eq(approvedGenerationSchemes.id, generationBatches.approvedGenerationSchemeId),
    )
    .where(inArray(ttsJobs.id, [...jobIds]))
  return new Map(rows.map((row) => [row.jobId, row.schemeName]))
}

/** Each batch's last executed word as a per-version row of that batch, keyed by batch id. */
async function loadTtsBatchLastWords(
  batchIds: readonly string[],
): Promise<Map<string, TtsJobListItem>> {
  const revisions = await loadTtsBatchLastRevisions(batchIds)
  const entries = await Promise.all(
    [...revisions].map(async ([batchId, revisionId]) => {
      const groups = await loadAudioTaskGroups(db, {
        batchId,
        taskKeys: [`revision:${revisionId}`, `word:${revisionId}`],
      })
      const [word] = await audioTaskListItems(groups)
      return word ? ([[batchId, word]] as const) : []
    }),
  )
  return new Map(entries.flat())
}

async function loadAudioTaskWords(groups: AudioTaskGroup[]): Promise<Map<string, TtsJobWord[]>> {
  const revisionIds = [
    ...new Set(groups.flatMap((group) => (group.revisionId ? [group.revisionId] : []))),
  ]
  const revisions = revisionIds.length
    ? await db
        .select(jobWordColumns)
        .from(wordRevisions)
        .innerJoin(words, eq(words.id, wordRevisions.wordId))
        .innerJoin(learningPurposes, eq(learningPurposes.id, wordRevisions.purposeId))
        .innerJoin(contentThemes, eq(contentThemes.id, wordRevisions.themeId))
        .where(inArray(wordRevisions.id, revisionIds))
    : []
  const byRevision = new Map(revisions.map((word) => [word.revisionId, word]))
  const wordIds = groups.flatMap((group) => (group.wordId ? [group.wordId] : []))
  const [unresolved, batchWords, pronunciationWords] = await Promise.all([
    loadTtsJobWords(
      groups
        .filter((group) => !group.revisionId && !group.batchId && !group.wordId)
        .map((group) => group.firstJobId),
    ),
    loadTtsBatchWords(groups.flatMap((group) => (group.batchId ? [group.batchId] : []))),
    wordIds.length
      ? db
          .select({ wordId: words.id, lemma: words.lemma })
          .from(words)
          .where(inArray(words.id, wordIds))
      : [],
  ])
  const byWord = new Map(
    pronunciationWords.map((row) => [
      row.wordId,
      {
        ...row,
        revisionId: null,
        revisionNumber: null,
        revisionStatus: null,
        purposeName: '',
        themeName: '',
      },
    ]),
  )
  return new Map(
    groups.map((group) => [
      group.key,
      group.batchId
        ? (batchWords.get(group.batchId) ?? [])
        : group.revisionId
          ? byRevision.has(group.revisionId)
            ? [byRevision.get(group.revisionId) as TtsJobWord]
            : []
          : group.wordId
            ? byWord.get(group.wordId)
              ? [byWord.get(group.wordId) as TtsJobWord]
              : []
            : (unresolved.get(group.firstJobId)?.words ?? []),
    ]),
  )
}

function audioTaskSummary(
  group: AudioTaskGroup,
  summary: TtsJobSummary,
  taskWords: TtsJobWord[],
  batch?: TtsJobBatchSummary,
): TtsJobListItem {
  return {
    ...summary,
    ...(batch ? { batch } : {}),
    id: group.firstJobId,
    taskKey: group.key,
    taskRevisionId: group.revisionId,
    taskWordId: group.wordId,
    latestAttemptId: group.latestJobId,
    attemptCount: group.jobIds.length,
    attempts: group.attempts,
    retryJobIds: group.retryJobIds,
    status: group.status,
    trigger: group.trigger,
    failureResolved: false,
    failureReason: group.failureReason,
    currentFailure: group.currentFailure,
    retryBlockedReason: group.retryBlockedReason,
    recoveredRevisionId: group.revisionId,
    itemCount: group.itemCount,
    succeededCount: group.succeededCount,
    failedCount: group.failedCount,
    pendingCount: group.pendingCount,
    runningCount: group.runningCount,
    cancelledCount: group.cancelledCount,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    words: taskWords,
    wordCount: group.batchId ? group.wordCounts.total : taskWords.length,
  }
}

async function loadTtsJobSummaries(jobIds: string[]): Promise<TtsJobSummary[]> {
  if (!jobIds.length) return []
  const resolvedIds = await resolvedPrerequisiteFailures(inArray(ttsJobs.id, jobIds))
  const resolution = sql<boolean>`(${resolvedFailedItems(ttsJobs.id)} or ${resolvedIds.length ? inArray(ttsJobs.id, resolvedIds) : sql`false`})`
  const rows = await db
    .select({
      id: ttsJobs.id,
      trigger: ttsJobs.trigger,
      status: ttsJobs.status,
      lastError: ttsJobs.lastError,
      execution: ttsJobs.executionSnapshot,
      providerName: sql<
        string | null
      >`(select ${ttsProviderVersions.displayName} from ${ttsProviderVersions} where ${ttsProviderVersions.id}::text = ${ttsJobs.executionSnapshot}->'provider'->>'providerVersionId')`,
      failureResolved: resolution,
      failureCode: ttsJobs.failureCode,
      recoveredRevisionId: ttsJobs.targetRevisionId,
      retryOfJobId: ttsJobs.retryOfTtsJobId,
      batchId: ttsJobs.batchId,
      replacing: sql<boolean>`coalesce(bool_or(${ttsJobItems.bindingMode} = 'replace'), false)`,
      retriedByJobId: sql<
        string | null
      >`(select child.id from tts_jobs child where child.retry_of_tts_job_id = ${ttsJobs.id} and child.status in ('pending', 'running') order by child.created_at desc, child.id desc limit 1)`,
      itemCount: sql<number>`count(${ttsJobItems.id})::int`,
      succeededCount: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'succeeded')::int`,
      failedCount: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'failed')::int`,
      pendingCount: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'pending')::int`,
      runningCount: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'running')::int`,
      cancelledCount: sql<number>`count(*) filter (where ${ttsJobItems.status} = 'cancelled')::int`,
      failureCodes: sql<
        string[]
      >`coalesce(array_agg(distinct ${ttsJobItems.errorCode}) filter (where ${ttsJobItems.errorCode} is not null), '{}')`,
      providerCallCount: sql<number>`(select count(*)::int from ${ttsProviderCalls} where ${ttsProviderCalls.ttsJobId} = ${ttsJobs.id})`,
      failedProviderCallCount: sql<number>`(select count(*)::int from ${ttsProviderCalls} where ${ttsProviderCalls.ttsJobId} = ${ttsJobs.id} and ${ttsProviderCalls.status} in ('failed', 'unknown'))`,
      inputCharacters: sql<number>`(select coalesce(sum(${ttsProviderCalls.inputCharacters}), 0)::int from ${ttsProviderCalls} where ${ttsProviderCalls.ttsJobId} = ${ttsJobs.id})`,
      averageLatencyMs: sql<
        number | null
      >`(select round(avg(${ttsProviderCalls.latencyMs}))::int from ${ttsProviderCalls} where ${ttsProviderCalls.ttsJobId} = ${ttsJobs.id})`,
      latestSupplierRequestId: sql<
        string | null
      >`(select ${ttsProviderCalls.supplierRequestId} from ${ttsProviderCalls} where ${ttsProviderCalls.ttsJobId} = ${ttsJobs.id} and ${ttsProviderCalls.supplierRequestId} is not null order by ${ttsProviderCalls.startedAt} desc limit 1)`,
      createdAt: ttsJobs.createdAt,
      startedAt: ttsJobs.startedAt,
      completedAt: ttsJobs.completedAt,
    })
    .from(ttsJobs)
    .leftJoin(ttsJobItems, eq(ttsJobItems.ttsJobId, ttsJobs.id))
    .where(inArray(ttsJobs.id, jobIds))
    .groupBy(ttsJobs.id)
    .orderBy(desc(ttsJobs.createdAt), desc(ttsJobs.id))

  return rows.map((row) => ({
    id: row.id,
    trigger: row.trigger as TtsJobSummary['trigger'],
    retryOfJobId: row.retryOfJobId,
    batchId: row.batchId,
    replacing: row.replacing,
    status: row.status as TtsJobStatus,
    waitingForProvider: row.status === 'pending' && row.lastError === '等待语音服务恢复',
    ...jobExecutionSummary(row),
    itemCount: row.itemCount,
    succeededCount: row.succeededCount,
    failedCount: row.failedCount,
    pendingCount: row.pendingCount,
    runningCount: row.runningCount,
    cancelledCount: row.cancelledCount,
    failureCodes: [
      ...new Set([...row.failureCodes, ...(row.failureCode ? [row.failureCode] : [])]),
    ],
    providerCallCount: row.providerCallCount,
    failedProviderCallCount: row.failedProviderCallCount,
    inputCharacters: row.inputCharacters,
    averageLatencyMs: row.averageLatencyMs,
    latestSupplierRequestId: row.latestSupplierRequestId,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
  }))
}

async function getTtsJobSummary(jobId: string): Promise<TtsJobSummary | null> {
  return (await loadTtsJobSummaries([jobId]))[0] ?? null
}

export async function getRevisionTtsState(
  revisionId: string,
  actor: ContentActor,
  storage?: ObjectStorageProvider,
): Promise<RevisionTtsState> {
  assertRead(actor)
  const content = await loadRevisionContentPackage(revisionId)
  if (!content) {
    return { configured: false, autoGenerateByDefault: false, items: [], latestJob: null }
  }
  const [wordPronunciations, includeBritish, questionContexts] = await Promise.all([
    loadCurrentPronunciations([content.revision.wordId], db),
    britishPronunciationExpected(db),
    loadQuestionContextRevisions([revisionId], db),
  ])
  const payload = content.packageValue.modules.find(
    ({ moduleType }) => moduleType === 'pronunciation',
  )?.payload
  const readings = {
    american: pronunciationReading(payload, 'american').readingKey,
    british: pronunciationReading(payload, 'british').readingKey,
  }
  const pronunciation = wordPronunciations.filter(
    ({ binding }) => binding.readingKey === readings[binding.accent],
  )
  const capability = expectedTtsCapability({
    british:
      includeBritish ||
      pronunciation.some(
        ({ binding }) => binding.accent === 'british' && binding.status === 'active',
      ),
    questionContext: questionContexts.has(revisionId),
  })
  const expected = extractTtsSourceInputs({
    capability,
    packageValue: content.packageValue,
    lemma: content.revision.lemma,
  })
  const [bindings, itemRows, deliveryByRevision] = await Promise.all([
    db
      .select({
        slotInstanceKey: revisionAudioBindings.slotInstanceKey,
        sourceTextHash: revisionAudioBindings.sourceTextHash,
        status: revisionAudioBindings.status,
        audioAssetId: revisionAudioBindings.audioAssetId,
      })
      .from(revisionAudioBindings)
      .where(
        and(
          eq(revisionAudioBindings.wordRevisionId, revisionId),
          inArray(revisionAudioBindings.status, ['active', 'stale']),
          inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
        ),
      ),
    db
      .select({
        id: ttsJobItems.id,
        jobId: ttsJobItems.ttsJobId,
        slotInstanceKey: ttsJobItems.slotInstanceKey,
        sourceTextHash: ttsJobItems.sourceTextHash,
        status: ttsJobItems.status,
        audioAssetId: ttsJobItems.audioAssetId,
        lastError: ttsJobItems.lastError,
        createdAt: ttsJobItems.createdAt,
      })
      .from(ttsJobItems)
      .where(
        or(
          and(
            eq(ttsJobItems.wordRevisionId, revisionId),
            inArray(ttsJobItems.slotKey, ['card.reading', 'question.context']),
          ),
          and(
            eq(ttsJobItems.wordId, content.revision.wordId),
            or(
              and(
                eq(ttsJobItems.accent, 'american'),
                eq(ttsJobItems.readingKey, readings.american),
              ),
              and(eq(ttsJobItems.accent, 'british'), eq(ttsJobItems.readingKey, readings.british)),
            ),
          ),
        ),
      )
      .orderBy(desc(ttsJobItems.createdAt)),
    loadTtsDeliveryReadiness([revisionId], db, storage, { forRelease: true }),
  ])
  const deliveryBySlot = new Map(
    (deliveryByRevision.get(revisionId)?.items ?? []).map((item) => [item.slotInstanceKey, item]),
  )
  const bindingBySlot = new Map(bindings.map((binding) => [binding.slotInstanceKey, binding]))
  for (const { binding } of pronunciation) {
    const slotInstanceKey = pronunciationSlot(binding.accent)
    bindingBySlot.set(slotInstanceKey, { ...binding, slotInstanceKey })
  }
  const latestItemBySlot = new Map<string, (typeof itemRows)[number]>()
  for (const item of itemRows) {
    if (!latestItemBySlot.has(item.slotInstanceKey))
      latestItemBySlot.set(item.slotInstanceKey, item)
  }
  const latestJobId = itemRows[0]?.jobId
  const latestJob = latestJobId ? await getTtsJobSummary(latestJobId) : null

  return {
    configured: true,
    autoGenerateByDefault: capability.autoGenerateByDefault,
    latestJob,
    items: expected.map((input) => {
      const binding = bindingBySlot.get(input.slotInstanceKey)
      const currentBinding =
        binding?.status === 'active' && binding.sourceTextHash === input.sourceTextHash
          ? binding
          : undefined
      const item = latestItemBySlot.get(input.slotInstanceKey)
      const delivery = deliveryBySlot.get(input.slotInstanceKey)
      const unavailableReason =
        delivery?.reason && delivery.reason in deliveryErrors
          ? (delivery.reason as keyof typeof deliveryErrors)
          : null
      return {
        slotKey: input.slotKey,
        accent: input.accent,
        slotInstanceKey: input.slotInstanceKey,
        contentRef: input.contentRef,
        label:
          input.slotKey === 'question.context' && input.contentRef
            ? `${slotLabels[input.slotKey]} · ${input.contentRef}`
            : slotLabels[input.slotKey],
        sourceText: input.sourceText,
        status: currentBinding
          ? unavailableReason
            ? 'unavailable'
            : 'succeeded'
          : item?.sourceTextHash === input.sourceTextHash &&
              (item.status === 'pending' || item.status === 'running' || item.status === 'failed')
            ? item.status
            : binding
              ? 'stale'
              : 'missing',
        audioAssetId: currentBinding?.audioAssetId ?? null,
        playbackPath:
          currentBinding && !unavailableReason
            ? `/dashboard/audio-assets/${currentBinding.audioAssetId}/playback`
            : null,
        error: unavailableReason
          ? deliveryErrors[unavailableReason]
          : item?.sourceTextHash === input.sourceTextHash
            ? presentTtsFailure(null, item.lastError)
            : null,
      }
    }),
  }
}

export async function getAdminAudioAsset(
  audioAssetId: string,
  actor: ContentActor,
): Promise<{
  storageBackend: string
  objectKey: string
  mimeType: string
  sha256: string
  byteSize: number
}> {
  assertRead(actor)
  const [asset] = await db
    .select({
      storageBackend: audioAssets.storageBackend,
      objectKey: audioAssets.objectKey,
      mimeType: audioAssets.mimeType,
      sha256: audioAssets.sha256,
      byteSize: audioAssets.byteSize,
    })
    .from(audioAssets)
    .where(
      and(
        eq(audioAssets.id, audioAssetId),
        isNull(audioAssets.objectDeletedAt),
        or(
          exists(
            db
              .select({ id: revisionAudioBindings.id })
              .from(revisionAudioBindings)
              .where(
                and(
                  eq(revisionAudioBindings.audioAssetId, audioAssets.id),
                  eq(revisionAudioBindings.status, 'active'),
                  inArray(revisionAudioBindings.slotKey, ['card.reading', 'question.context']),
                ),
              ),
          ),
          exists(
            db
              .select({ id: wordPronunciationBindings.id })
              .from(wordPronunciationBindings)
              .innerJoin(words, eq(words.id, wordPronunciationBindings.wordId))
              .where(
                and(
                  eq(wordPronunciationBindings.audioAssetId, audioAssets.id),
                  eq(wordPronunciationBindings.status, 'active'),
                  eq(
                    wordPronunciationBindings.sourceTextHash,
                    sql`encode(sha256(convert_to(to_json(${words.lemma})::text, 'UTF8')), 'hex')`,
                  ),
                ),
              ),
          ),
        ),
      ),
    )
    .limit(1)
  if (!asset) throw new ContentServiceError('音频资产不存在', 'NOT_FOUND')
  return asset
}

const pronunciationSlots = ['word.pronunciation.us', 'word.pronunciation.uk'] as const

/** The selected revision's pronunciation, or the word's default when the list has no revision. */
export async function listWordPronunciationAudio(
  wordIds: readonly string[],
  actor: ContentActor,
  revisionByWord?: ReadonlyMap<string, string | null>,
): Promise<Record<string, WordPronunciationAudio[]>> {
  assertRead(actor)
  if (wordIds.length === 0) return {}
  const [pronunciation, lemmas, payloadByWord] = await Promise.all([
    loadCurrentPronunciations([...wordIds], db),
    db
      .select({ id: words.id, lemma: words.lemma })
      .from(words)
      .where(inArray(words.id, [...wordIds])),
    revisionByWord
      ? loadRevisionContentPackages(
          wordIds.flatMap((wordId) => {
            const revisionId = revisionByWord.get(wordId)
            return revisionId ? [revisionId] : []
          }),
          db,
        ).then(
          (packages) =>
            new Map(
              [...packages.values()].flatMap((content) =>
                content
                  ? [
                      [
                        content.revision.wordId,
                        content.packageValue.modules.find(
                          ({ moduleType }) => moduleType === 'pronunciation',
                        )?.payload,
                      ] as const,
                    ]
                  : [],
              ),
            ),
        )
      : loadDefaultPronunciations(wordIds, db),
  ])
  const lemmaHash = new Map(lemmas.map(({ id, lemma }) => [id, stableGenerationHash(lemma)]))
  const assetBySlot = new Map(
    pronunciation.flatMap(({ binding, asset }) =>
      binding.status === 'active' &&
      !asset.objectDeletedAt &&
      (!revisionByWord || payloadByWord.has(binding.wordId)) &&
      binding.readingKey ===
        pronunciationReading(payloadByWord.get(binding.wordId), binding.accent).readingKey &&
      binding.sourceTextHash === lemmaHash.get(binding.wordId)
        ? [[`${binding.wordId}:${pronunciationSlot(binding.accent)}`, asset.id] as const]
        : [],
    ),
  )
  const result: Record<string, WordPronunciationAudio[]> = {}
  for (const wordId of wordIds) {
    const audio = pronunciationSlots.flatMap((slotKey) => {
      const audioAssetId = assetBySlot.get(`${wordId}:${slotKey}`)
      return audioAssetId
        ? [
            {
              slotKey,
              label: slotLabels[slotKey],
              playbackPath: `/dashboard/audio-assets/${audioAssetId}/playback`,
            },
          ]
        : []
    })
    if (audio.length > 0) result[wordId] = audio
  }
  return result
}
