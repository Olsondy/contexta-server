import { publicActivityLines } from '@/components/agent/agent-turn-history'
import type { AssistantAvatarPresentation } from '@/components/agent/avatar/state'
import type { MoonMode } from '@/components/agent/moon/geometry'
import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-contracts'

/** What a Turn still needs after its reply; `creating` is a confirmation the server is handling. */
export type TurnNeed = { kind: 'confirmation' | 'input' | 'creating'; actionable: boolean }

export type TurnFacts = {
  stage?: AgentTurnStage
  activities: SchemeAgentToolActivity[]
  /** The reply is still being received or written out. */
  running: boolean
  /** The request itself failed, so no terminal stage arrived. */
  requestFailed?: boolean
  need?: TurnNeed | null
  /** Stored steps without a stored reply: how the Turn ended is unknown. */
  unfinished?: boolean
}

const composingLabels = {
  text: '正在组织回复',
  query_result: '正在组织查询结果',
  word_recommendation: '正在整理词条建议',
  clarification: '正在准备补充问题',
  scheme: '正在整理方案',
} as const

/** Everything the thread shows about one Turn, derived from public facts only. */
export function turnProgress({
  stage,
  activities,
  running,
  requestFailed,
  need,
  unfinished,
}: TurnFacts) {
  const lines = publicActivityLines(activities)
  const phase = requestFailed ? 'failed' : stage?.phase
  const active = running && phase !== 'completed' && phase !== 'failed' && phase !== 'interrupted'
  // A started step is the live line until it finishes; after the Turn it stays as unfinished.
  const steps = active ? lines.filter((line) => line.status !== 'started') : lines
  const line = (mode: MoonMode, label: string) => ({ mode, label, steps, active })

  if (need?.kind === 'creating') return line('working', '正在创建任务')
  if (phase === 'failed') return line('failed', '本轮处理失败')
  if (phase === 'interrupted') return line('stopped', '本轮已停止')
  if (active) {
    if (stage?.phase === 'composing') return line('working', composingLabels[stage.artifactKind])
    const current = lines.filter((item) => item.status === 'started').at(-1)
    return current ? line('working', current.summary) : line('thinking', '思考中')
  }
  if (need) {
    const label = need.kind === 'confirmation' ? '确认' : '补充信息'
    return line('waiting', need.actionable ? `等待你${label}` : `等待${label}`)
  }
  return unfinished ? line('stopped', '处理未完成') : line('done', '')
}

export type TurnProgress = ReturnType<typeof turnProgress>

const STEP_INTERVAL_MS = 300

/** Steps that arrive together settle one by one; `flush` releases the rest at once. */
export function paceSteps({
  shown,
  total,
  flush,
  sinceLastMs,
}: {
  shown: number
  total: number
  flush: boolean
  sinceLastMs: number
}): { shown: number; waitMs: number | null } {
  if (flush || shown >= total) return { shown: total, waitMs: null }
  if (sinceLastMs < STEP_INTERVAL_MS) return { shown, waitMs: STEP_INTERVAL_MS - sinceLastMs }
  return { shown: shown + 1, waitMs: shown + 1 < total ? STEP_INTERVAL_MS : null }
}

export function formatTurnSeconds(ms: number) {
  return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} 秒`
}

/** The end line of a Turn, such as `3 步 · 用时 8.2 秒 · Codex · gpt-6-astra`. */
export function turnSummary(
  progress: TurnProgress,
  { tookMs, modelLabel }: { tookMs?: number; modelLabel?: string | null },
) {
  const failed = progress.steps.filter((step) => step.status === 'failed').length
  const parts = [
    progress.label,
    progress.steps.length
      ? `${progress.steps.length} 步${failed ? `（${failed} 步未完成）` : ''}`
      : '',
    tookMs === undefined ? '' : `用时 ${formatTurnSeconds(tookMs)}`,
    modelLabel,
  ].filter(Boolean)
  return parts.join(' · ') || '已完成'
}

/**
 * The one avatar of a Conversation. `turn` is the latest Turn started on this page; `need` is the
 * newest open request anywhere in the Conversation that this operator can act on.
 */
export function conversationAvatar({
  empty,
  turn,
  need,
  created,
}: {
  empty: boolean
  turn?: Pick<TurnFacts, 'stage' | 'activities' | 'running' | 'requestFailed'>
  need?: TurnNeed | null
  created: boolean
}): AssistantAvatarPresentation {
  const progress = turn && turnProgress(turn)
  if (turn && progress?.active) {
    if (turn.stage?.phase === 'composing') return { state: 'composing', animated: true }
    // Thinking between steps keeps the pose of the work already under way.
    const latest = publicActivityLines(turn.activities).at(-1)
    const acting = latest && latest.tool !== 'understand_request'
    return { state: acting ? 'acting' : 'understanding', animated: true }
  }
  if (need?.kind === 'creating') return { state: 'acting', animated: true }
  if (progress?.mode === 'failed') return { state: 'failed', animated: true }
  if (need) return { state: need.kind, animated: true }
  if (created) return { state: 'created', animated: true, followPointer: true }
  if (turn) {
    return progress?.mode === 'stopped'
      ? { state: 'interrupted', animated: false, followPointer: true }
      : { state: 'completed', animated: true, followPointer: true }
  }
  return { state: 'idle', animated: empty, followPointer: true }
}
