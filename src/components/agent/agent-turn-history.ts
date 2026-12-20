import { publicAgentActivityKeys } from '@/modules/content/generation/agent-activity-contracts'
import type { AgentQueryResult } from '@/modules/content/generation/agent-query-result'
import {
  type AgentTurnStage,
  completedStageFromPresentation,
} from '@/modules/content/generation/agent-turn-presentation'
import {
  type SchemeAgentToolActivity,
  schemeAgentToolActivitySchema,
  schemeAgentTurnTraceSchema,
} from '@/modules/content/generation/scheme-chat-contracts'
import type {
  SchemeAgentTurnDto,
  SchemeWorkbenchMessageDto,
} from '@/modules/content/generation/workbench-service'

/**
 * One line per public step: a call's start is replaced by its latest status. Background reads that
 * older Turns persisted are left out, as the live process no longer shows them.
 */
export function publicActivityLines(activities: SchemeAgentToolActivity[]) {
  const lines: Array<{
    id: string
    tool: SchemeAgentToolActivity['tool']
    summary: string
    result?: string
    points?: string[]
    status: SchemeAgentToolActivity['status']
    offsetMs?: number
  }> = []
  for (const [index, activity] of activities.entries()) {
    if (!publicAgentActivityKeys.has(activity.tool)) continue
    const existing = activity.callId
      ? lines.findIndex((line) => line.id === activity.callId)
      : activity.status !== 'started'
        ? lines.reduce(
            (match, line, lineIndex) =>
              line.tool === activity.tool && line.status === 'started' ? lineIndex : match,
            -1,
          )
        : -1
    const previous = lines[existing]
    if (previous && previous.status !== 'started' && activity.status === 'started') continue
    const line = {
      id: previous?.id ?? activity.callId ?? `activity-${index}`,
      tool: activity.tool,
      summary: activity.summary,
      ...(activity.result ? { result: activity.result } : {}),
      ...(activity.points?.length ? { points: activity.points } : {}),
      status: activity.status,
      ...(activity.offsetMs !== undefined ? { offsetMs: activity.offsetMs } : {}),
    }
    if (existing >= 0) lines[existing] = line
    else lines.push(line)
  }
  return lines
}

type ProcessMessage = Pick<
  SchemeWorkbenchMessageDto,
  'id' | 'role' | 'kind' | 'status' | 'structuredContent'
>

/** Attach one process block to the public reply, or the first activity if no reply exists. */
export function persistedActivityGroups(messages: ProcessMessage[]) {
  const groups = new Map<string, { activities: SchemeAgentToolActivity[]; interrupted: boolean }>()
  let firstActivityId: string | undefined
  let replyId: string | undefined
  let activities: SchemeAgentToolActivity[] = []
  let interrupted = false
  function flush() {
    const anchor = replyId ?? firstActivityId
    if (anchor && activities.length) groups.set(anchor, { activities, interrupted })
    firstActivityId = undefined
    replyId = undefined
    activities = []
    interrupted = false
  }
  for (const message of messages) {
    if (message.role === 'user' && message.kind === 'text') flush()
    if (message.kind === 'activity') {
      const parsed = schemeAgentToolActivitySchema.safeParse(message.structuredContent)
      if (parsed.success) {
        firstActivityId ??= message.id
        activities.push(parsed.data)
      }
    }
    if (message.role === 'assistant' && message.kind === 'text') {
      replyId ??= message.id
      interrupted ||= message.status === 'interrupted'
    }
  }
  flush()
  return groups
}

export function persistedCompletedStages(messages: ProcessMessage[]): Map<string, AgentTurnStage> {
  const stages = new Map<string, AgentTurnStage>()
  for (const message of messages) {
    if (message.role !== 'assistant' || message.kind !== 'text' || message.status !== 'completed') {
      continue
    }
    const trace = schemeAgentTurnTraceSchema.safeParse(message.structuredContent)
    if (trace.success && trace.data.presentation) {
      stages.set(message.id, completedStageFromPresentation(trace.data.presentation))
    }
  }
  return stages
}

export function persistedTerminalStages(turns: SchemeAgentTurnDto[]): Map<string, AgentTurnStage> {
  const stages = new Map<string, AgentTurnStage>()
  for (const turn of turns) {
    if (turn.assistantMessageId && (turn.status === 'failed' || turn.status === 'interrupted')) {
      stages.set(turn.assistantMessageId, { phase: turn.status })
    }
  }
  return stages
}

export function persistedQueryResults(messages: ProcessMessage[]): Map<string, AgentQueryResult> {
  const results = new Map<string, AgentQueryResult>()
  for (const message of messages) {
    if (message.role !== 'assistant' || message.kind !== 'text' || message.status !== 'completed') {
      continue
    }
    const trace = schemeAgentTurnTraceSchema.safeParse(message.structuredContent)
    if (trace.success && trace.data.queryResult) results.set(message.id, trace.data.queryResult)
  }
  return results
}

export function persistedTurnsByAssistantMessage(
  turns: SchemeAgentTurnDto[],
  messages: SchemeWorkbenchMessageDto[],
): Map<string, SchemeAgentTurnDto> {
  const turnsByUserMessageId = new Map(turns.map((turn) => [turn.id, turn]))
  const turnsByAssistantMessageId = new Map<string, SchemeAgentTurnDto>()
  let currentTurn: SchemeAgentTurnDto | undefined

  for (const message of messages) {
    if (message.role === 'user' && message.kind === 'text') {
      currentTurn = turnsByUserMessageId.get(message.id)
      continue
    }
    if (message.role !== 'assistant' || message.kind !== 'text' || !currentTurn) continue
    turnsByAssistantMessageId.set(message.id, currentTurn)
    currentTurn = undefined
  }

  return turnsByAssistantMessageId
}

/**
 * Word recommendations are stored before the turn's reply text, so read order places each
 * card right after the reply of the same turn. Cards without a stored reply keep their place.
 */
export function readingOrderMessages(
  messages: SchemeWorkbenchMessageDto[],
): SchemeWorkbenchMessageDto[] {
  const turnOf = (message: SchemeWorkbenchMessageDto) =>
    message.role === 'assistant' && message.kind === 'clarification'
      ? message.idempotencyKey?.match(/^word-recommendation:([^:]+):/u)?.[1]
      : undefined
  const repliedTurns = new Set(
    messages.flatMap((message) =>
      message.role === 'assistant' && message.kind === 'text' && message.idempotencyKey
        ? [message.idempotencyKey.replace(/^assistant:/u, '')]
        : [],
    ),
  )
  const deferred = (turnId: string | undefined) => Boolean(turnId && repliedTurns.has(turnId))
  return messages.flatMap((message) => {
    if (deferred(turnOf(message))) return []
    const turnId =
      message.role === 'assistant' && message.kind === 'text'
        ? message.idempotencyKey?.replace(/^assistant:/u, '')
        : undefined
    if (!turnId) return [message]
    return [message, ...messages.filter((candidate) => turnOf(candidate) === turnId)]
  })
}

export function transientTurnWasPersisted(
  persistedTailAtSend: string | null | undefined,
  currentPersistedTail: string | undefined,
): boolean {
  return persistedTailAtSend !== undefined && persistedTailAtSend !== (currentPersistedTail ?? null)
}
