import { addCalendarDays, businessDate } from '@/lib/business-calendar'
import type { TtsJobAttemptSummary, TtsJobListItem } from './contracts'

export const audioActivityDays = [
  { day: 'today', label: '今天' },
  { day: 'yesterday', label: '昨天' },
  { day: 'recent', label: '近 7 天' },
  { day: 'earlier', label: '更早' },
] as const

/** Use the server's business-calendar bucket across hydration and background refreshes. */
export function audioTaskActivityDay(job: TtsJobListItem, now = new Date()) {
  if (job.activityDay) return job.activityDay
  const today = businessDate(now)
  const day = businessDate(new Date(job.updatedAt ?? job.completedAt ?? job.createdAt))
  if (day >= today) return 'today'
  if (day === addCalendarDays(today, -1)) return 'yesterday'
  return day > addCalendarDays(today, -7) ? 'recent' : 'earlier'
}

export function audioItemCounts(job: TtsJobListItem) {
  const remaining = Math.max(0, job.itemCount - job.succeededCount - job.failedCount)
  return {
    succeeded: job.succeededCount,
    failed: job.failedCount,
    running: job.runningCount ?? (job.status === 'running' ? remaining : 0),
    queued: job.pendingCount ?? (job.status === 'pending' ? remaining : 0),
    cancelled: job.cancelledCount ?? (job.status === 'cancelled' ? remaining : 0),
  }
}

type ExecutionCounts = Pick<
  TtsJobAttemptSummary,
  | 'status'
  | 'itemCount'
  | 'succeededCount'
  | 'failedCount'
  | 'pendingCount'
  | 'runningCount'
  | 'cancelledCount'
>

/** How one execution ended, read from its own items; mixed results are a partial failure. */
export type AudioExecutionOutcome =
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'running'
  | 'queued'
  | 'cancelled'

/** The words both task center tabs use for a generation's result. */
export const audioOutcomeLabels: Record<AudioExecutionOutcome, string> = {
  succeeded: '已生成',
  partial: '部分失败',
  failed: '生成失败',
  running: '生成中',
  queued: '排队中',
  cancelled: '已取消',
}

/**
 * The items decide: one word of a running batch job can already be done. The job's own status
 * only speaks when an execution has no items or its item counts are unknown.
 */
export function audioExecutionOutcome(execution: ExecutionCounts): AudioExecutionOutcome {
  const jobOutcome: AudioExecutionOutcome =
    execution.status === 'pending' ? 'queued' : execution.status
  if ((execution.runningCount ?? 0) > 0) return 'running'
  if ((execution.pendingCount ?? 0) > 0) return 'queued'
  if (execution.itemCount === 0) return jobOutcome
  if (execution.failedCount > 0) return execution.succeededCount > 0 ? 'partial' : 'failed'
  if ((execution.cancelledCount ?? 0) > 0) return 'cancelled'
  const countsKnown = execution.runningCount !== undefined || execution.pendingCount !== undefined
  return countsKnown ? 'succeeded' : jobOutcome
}

/**
 * "首次生成", "第 3 次 · 重试", "第 4 次 · 重新生成": the order of an execution among a version's
 * executions and why it ran. `ordinal` counts from 1 for the oldest.
 */
export function audioExecutionTitle(
  execution: Pick<TtsJobAttemptSummary, 'trigger' | 'retryOfJobId' | 'replacing'>,
  ordinal: number,
): string {
  const source = execution.retryOfJobId
    ? '重试'
    : execution.trigger === 'external_import'
      ? '导入'
      : execution.replacing
        ? '重新生成'
        : null
  if (ordinal <= 1) return source ? `首次 · ${source}` : '首次生成'
  return `第 ${ordinal} 次 · ${source ?? '补全'}`
}

/** What an execution covered: all of the version's audio, or only some named items. */
export function audioExecutionScope(
  execution: Pick<TtsJobAttemptSummary, 'itemCount' | 'itemLabels'>,
  total: number,
): { partial: boolean; text: string; badge?: string } {
  const count = execution.itemCount
  if (!total || count >= total) return { partial: false, text: `全部 ${count} 项` }
  const [first] = execution.itemLabels ?? []
  return {
    partial: true,
    text: count === 1 && first ? first : first ? `${first} 等 ${count} 项` : `${count} 项`,
    badge: `仅 ${count} 项`,
  }
}

/** Keep the newest execution's outcome separate from the task's current slot summary. */
export function audioLatestActivity(job: TtsJobListItem) {
  const attempts: TtsJobAttemptSummary[] = [...(job.attempts?.length ? job.attempts : [job])].sort(
    (a, b) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id.localeCompare(a.id),
  )
  const latest: TtsJobAttemptSummary = attempts[0] ?? job
  const count = job.attemptCount ?? attempts.length
  const outcome = audioExecutionOutcome(latest)
  const active = outcome === 'running' || outcome === 'queued'
  const at = new Date(
    job.failureResolved
      ? (job.updatedAt ?? latest.completedAt ?? latest.createdAt)
      : active
        ? (job.updatedAt ?? latest.startedAt ?? latest.createdAt)
        : (latest.completedAt ?? job.updatedAt ?? latest.createdAt),
  )
  // "首次生成完成", "第 3 次重试中", "第 2 次重新生成排队中".
  const action = audioExecutionTitle(latest, count).replace(' · ', '')
  const result: Record<AudioExecutionOutcome, string> = {
    succeeded: '完成',
    partial: '部分失败',
    failed: '失败',
    running: '中',
    queued: '排队中',
    cancelled: '已取消',
  }
  const text = job.failureResolved
    ? '原失败音频已补齐'
    : job.waitingForProvider && latest.status === 'pending'
      ? '等待语音服务恢复'
      : `${action}${result[outcome]}`
  return {
    latest,
    active,
    at,
    text,
    failed: !job.failureResolved && (outcome === 'failed' || outcome === 'partial'),
  }
}
