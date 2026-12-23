import { z } from 'zod'
import type {
  GenerationTaskBatchDto,
  GenerationTaskRunDto,
} from '@/modules/content/generation/task-center-service'
import {
  MAX_WORD_SEARCH_LENGTH,
  matchesWordSearch,
  splitLemmaList,
} from '@/modules/content/word-rules'

/** Word tasks a collapsed Batch row previews; the full list ships only for the open Batch. */
export const BATCH_TASK_PREVIEW = 10

const wordSearch = z.string().trim().max(MAX_WORD_SEARCH_LENGTH).catch('')
const positivePage = z.coerce.number().int().positive().max(1_000_000).catch(1)
export const taskCenterQuerySchema = z.object({
  tab: z.enum(['text', 'audio']).catch('text'),
  page: positivePage,
  batch: z.uuid().optional().catch(undefined),
  ttsJob: z.uuid().optional().catch(undefined),
  ttsRevision: z.uuid().optional().catch(undefined),
  ttsAttempt: z.uuid().optional().catch(undefined),
  /** An open bulk audio operation (#273) and the filters of its word list. */
  ttsBatch: z.uuid().optional().catch(undefined),
  ttsBatchPage: positivePage,
  ttsBatchSearch: wordSearch,
  /** `attention`: words of the batch that still have failed audio. */
  ttsBatchView: z.enum(['all', 'attention']).catch('all'),
  audioPage: positivePage,
  audioSearch: wordSearch,
  /** Like the text tab's `status`: `attention` is failed or cancelled audio tasks. */
  audioStatus: z.enum(['all', 'attention', 'running', 'pending', 'succeeded']).catch('all'),
  audioTrigger: z.enum(['all', 'automatic', 'manual', 'external_import']).catch('all'),
  q: wordSearch,
  search: z.string().trim().max(200).catch(''),
  status: z.enum(['all', 'attention', 'running', 'succeeded', 'pending']).catch('all'),
  runPage: positivePage,
  focusRun: z.uuid().optional().catch(undefined),
  view: z.enum(['all', 'attention', 'retries', 'history', 'content']).catch('all'),
  runStatus: z
    .enum(['all', 'attention', 'pending', 'running', 'succeeded', 'failed', 'cancelled'])
    .catch('all'),
  retryScope: z.enum(['all', 'latest']).catch('all'),
  /** Quality grade of the produced draft; `low` is D and F (ADR 0092). */
  runGrade: z.enum(['all', 'low', 'A', 'B', 'C', 'D', 'F', 'ungraded']).catch('all'),
})
export type TaskCenterQuery = z.infer<typeof taskCenterQuerySchema>
export const TASK_RUN_PAGE_SIZE = 20
export const TASK_BATCH_PAGE_SIZE = 20

export function taskCenterHref(query: TaskCenterQuery, changes: Partial<TaskCenterQuery> = {}) {
  const next = { ...query, ...changes }
  if (
    [
      'ttsJob',
      'ttsRevision',
      'tab',
      'audioPage',
      'audioSearch',
      'audioStatus',
      'audioTrigger',
    ].some((key) => key in changes) &&
    !('ttsAttempt' in changes)
  )
    next.ttsAttempt = undefined
  if (
    ['batch', 'q', 'view', 'runStatus', 'runGrade', 'retryScope', 'runPage', 'tab'].some(
      (key) => key in changes,
    )
  )
    next.focusRun = undefined
  // Leaving the audio list's current page or filters closes an open audio batch.
  if (
    ['tab', 'audioPage', 'audioSearch', 'audioStatus', 'audioTrigger'].some(
      (key) => key in changes,
    ) &&
    !('ttsBatch' in changes)
  )
    next.ttsBatch = undefined
  if (next.ttsBatch !== query.ttsBatch) {
    if (!('ttsBatchPage' in changes)) next.ttsBatchPage = 1
    if (!('ttsBatchSearch' in changes)) next.ttsBatchSearch = ''
    if (!('ttsBatchView' in changes)) next.ttsBatchView = 'all'
    if (!('ttsJob' in changes)) next.ttsJob = undefined
  }
  if (next.batch) {
    next.tab = 'text'
    next.ttsJob = undefined
    next.ttsRevision = undefined
    next.ttsAttempt = undefined
    next.ttsBatch = undefined
  }
  if (next.ttsBatch) next.tab = 'audio'
  if (next.ttsJob) next.tab = 'audio'
  else {
    next.ttsRevision = undefined
    next.ttsAttempt = undefined
  }
  if (next.batch !== query.batch) {
    if (changes.runStatus === undefined) next.runStatus = 'all'
    if (changes.retryScope === undefined) next.retryScope = 'all'
    if (changes.runGrade === undefined) next.runGrade = 'all'
  }
  if (next.tab === 'audio') {
    next.runStatus = 'all'
    next.retryScope = 'all'
    next.runGrade = 'all'
  }
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(next)) {
    if (
      (key === 'runStatus' ||
        key === 'retryScope' ||
        key === 'runGrade' ||
        key === 'ttsBatchView') &&
      value === 'all'
    )
      continue
    if (key === 'ttsBatchPage' && value === 1) continue
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return `/dashboard/tasks?${params.toString()}`
}

/** One stopped purpose group in operator words (ADR 0110); never shows the internal code. */
export function repetitionStopText(
  stop: GenerationTaskBatchDto['repetitionStops'][number],
  withPurpose = false,
): string {
  const percent = `${Math.round(stop.value * 100)}%`
  const signal =
    stop.signal === 'reading-openings'
      ? `主阅读开头重复 ${percent}`
      : stop.signal === 'question-openings'
        ? `题目语境开头重复 ${percent}`
        : `人名 ${stop.word ?? ''} 出现在 ${percent} 的主阅读中`
  return `${withPurpose ? `${stop.purposeName} · ${stop.themeName}：` : ''}${signal}，已停止 ${stop.stoppedCount} 个排队任务`
}

/** One group stopped for bad model output (ADR 0122). */
export function outputStopText(
  stop: GenerationTaskBatchDto['outputStops'][number],
  withPurpose = false,
): string {
  const reasoning =
    stop.averageReasoningTokens === null
      ? ''
      : `，平均思考 ${stop.averageReasoningTokens.toLocaleString('en-US')} token`
  return `${withPurpose ? `${stop.purposeName} · ${stop.themeName}：` : ''}最近 ${stop.sampleCount} 个词中 ${stop.badCount} 个需返工、失败或质量偏低${reasoning}，已停止 ${stop.stoppedCount} 个排队任务`
}

export const taskRunLabels: Record<GenerationTaskRunDto['status'], string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已生成',
  failed: '生成失败',
  cancelled: '已取消',
}

export const taskStageNameLabels: Record<GenerationTaskRunDto['stages'][number]['name'], string> = {
  content: '内容生成',
}

export const taskStageStatusLabels: Record<
  GenerationTaskRunDto['stages'][number]['status'],
  string
> = {
  pending: '等待执行',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  skipped: '已跳过',
}

export const taskCallStatusLabels: Record<GenerationTaskRunDto['calls'][number]['status'], string> =
  {
    running: '调用中',
    succeeded: '调用成功',
    failed: '调用失败',
    unknown: '结果未知',
    cancelled: '已取消',
  }

/** Failed and cancelled counts among each retry chain's latest run. */
export function taskAttentionCounts(batch: GenerationTaskBatchDto) {
  const replaced = new Set(batch.retries.map((run) => run.retryOfRunId))
  const current = [...batch.runs, ...batch.retries].filter((run) => !replaced.has(run.runId))
  return {
    failed: current.filter((run) => run.status === 'failed').length,
    cancelled: current.filter((run) => run.status === 'cancelled').length,
  }
}

const validationFailureSchema = z.object({
  errors: z.array(z.object({ path: z.string(), message: z.string().trim().min(1) })).min(1),
})

function validationLocation(path: string): string {
  const question = /^questions\[(\d+)\]/u.exec(path)
  if (question) return `第 ${Number(question[1]) + 1} 题：`
  const sense = /^senses\[(\d+)\]/u.exec(path)
  if (sense) return `词义 ${Number(sense[1]) + 1}：`
  return path.startsWith('anchorReading') ? '主阅读：' : ''
}

/**
 * Content validation items behind a failed Run, worded for content operators. Other failure
 * kinds (Provider, limits, recovery) carry technical codes and return nothing here.
 */
export function validationFailureReasons(lastError: unknown): string[] {
  const parsed = validationFailureSchema.safeParse(lastError)
  if (!parsed.success) return []
  return [
    ...new Set(
      parsed.data.errors.map((error) =>
        // Messages that already name their question or sense keep their own wording.
        error.message.startsWith('第 ')
          ? error.message
          : `${validationLocation(error.path)}${error.message}`,
      ),
    ),
  ]
}

export function taskRunError(run: GenerationTaskRunDto): string {
  if (run.stoppedByRepetition) return '题材重复，已自动停止；可在批次详情中继续生成。'
  if (run.stoppedByOutput) return '模型输出异常，已自动停止；模型恢复后可在批次详情中继续生成。'
  const sources = [run.lastError, run.job.lastError, ...run.stages.map((stage) => stage.lastError)]
  for (const source of sources) {
    if (typeof source === 'string' && source.trim()) return source
    if (source && typeof source === 'object') {
      if (typeof source.message === 'string' && source.message.trim()) return source.message
      if (typeof source.code === 'string' && source.code.trim()) return source.code
    }
  }
  return run.status === 'cancelled'
    ? '该任务已取消。需要继续时可人工重试。'
    : '生成未成功，请管理员查看诊断信息后重试。'
}

export const taskRunGradeLabels: Record<TaskCenterQuery['runGrade'], string> = {
  all: '全部等级',
  low: '低质量（D、F）',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  F: 'F',
  ungraded: '未评级',
}

function matchesRunGrade(run: GenerationTaskRunDto, grade: TaskCenterQuery['runGrade']) {
  if (grade === 'all') return true
  const value = run.revision?.quality?.grade
  if (grade === 'ungraded') return Boolean(run.revision) && !value
  if (grade === 'low') return value === 'D' || value === 'F'
  return value === grade
}

export function taskRunList(
  batch: GenerationTaskBatchDto,
  query: TaskCenterQuery,
  submittedRunIds?: readonly string[],
) {
  const all = [...batch.runs, ...batch.retries]
  const replaced = new Set(batch.retries.map((run) => run.retryOfRunId))
  const current = all.filter((run) => !replaced.has(run.runId))
  const submitted = submittedRunIds === undefined ? undefined : new Set(submittedRunIds)
  const scope =
    query.view === 'history'
      ? all
      : query.view === 'retries'
        ? batch.retries.filter((run) => submitted === undefined || submitted.has(run.runId))
        : current.filter((run) =>
            query.view === 'attention'
              ? ['failed', 'cancelled'].includes(run.status)
              : query.view === 'content'
                ? !['failed', 'cancelled'].includes(run.status)
                : true,
          )
  const lemmas = splitLemmaList(query.q)
  const matching = scope
    .filter(
      (run) =>
        matchesWordSearch(run.lemma, lemmas) &&
        (query.runStatus === 'all' ||
          (query.runStatus === 'attention'
            ? ['failed', 'cancelled'].includes(run.status)
            : run.status === query.runStatus)) &&
        matchesRunGrade(run, query.runGrade),
    )
    .sort(
      (left, right) =>
        Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
        right.runId.localeCompare(left.runId),
    )
  const totalPages = Math.max(1, Math.ceil(matching.length / TASK_RUN_PAGE_SIZE))
  const focusIndex = query.focusRun ? matching.findIndex((run) => run.runId === query.focusRun) : -1
  const page =
    focusIndex >= 0
      ? Math.floor(focusIndex / TASK_RUN_PAGE_SIZE) + 1
      : Math.min(query.runPage, totalPages)
  const activeWords = new Set(
    all.filter((run) => ['pending', 'running'].includes(run.status)).map((run) => run.wordId),
  )
  return {
    items: matching.slice((page - 1) * TASK_RUN_PAGE_SIZE, page * TASK_RUN_PAGE_SIZE),
    total: matching.length,
    page,
    totalPages,
    /** Finished runs that may be regenerated with an operator note. */
    regenerableIds: new Set(
      current
        .filter(
          (run) =>
            ['failed', 'cancelled', 'succeeded'].includes(run.status) &&
            !activeWords.has(run.wordId) &&
            run.revision?.status !== 'in_review',
        )
        .map((run) => run.runId),
    ),
    retryableIds: new Set(
      current
        .filter(
          (run) => ['failed', 'cancelled'].includes(run.status) && !activeWords.has(run.wordId),
        )
        .map((run) => run.runId),
    ),
  }
}

export function summarizeTaskCalls(calls: GenerationTaskRunDto['calls']) {
  const costs = new Map<
    string,
    { currency: string; source: 'estimated' | 'provider_reported'; micros: number }
  >()
  let unknownCosts = 0
  let unknownTokens = 0
  let tokens = 0
  for (const call of calls) {
    if (call.inputTokens === null || call.outputTokens === null) unknownTokens++
    tokens += (call.inputTokens ?? 0) + (call.outputTokens ?? 0)
    if (call.costMicros === null || !call.costCurrency || call.costSource === 'unknown') {
      unknownCosts++
      continue
    }
    const key = `${call.costCurrency}:${call.costSource}`
    const entry = costs.get(key) ?? {
      currency: call.costCurrency,
      source: call.costSource,
      micros: 0,
    }
    entry.micros += call.costMicros
    costs.set(key, entry)
  }
  return { tokens, unknownTokens, unknownCosts, costs: [...costs.values()] }
}
