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
    durationMs?: number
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
      ...(activity.durationMs !== undefined ? { durationMs: activity.durationMs } : {}),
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

type ThreadMessage = ProcessMessage &
  Pick<SchemeWorkbenchMessageDto, 'idempotencyKey' | 'createdAt'>

export type ConversationThreadTurn<Message> = {
  kind: 'turn'
  key: string
  turnId?: string
  /** When the message that started the Turn was stored. */
  startedAt?: string
  reply?: Message
  activities: SchemeAgentToolActivity[]
  /** Proposals, word recommendations and question sets, in stored order. */
  cards: Message[]
}

export type ConversationThreadEntry<Message> =
  | { kind: 'user' | 'answers'; key: string; message: Message }
  | ConversationThreadTurn<Message>

/** One key per Turn, shared by its streamed and its saved form, so saving does not remount it. */
export function turnEntryKey(turnId: string) {
  return `turn:${turnId}`
}

function storedTurnId(message: Pick<ThreadMessage, 'idempotencyKey'>) {
  return message.idempotencyKey?.match(/^(?:assistant|activity|word-recommendation):([^:]+)/u)?.[1]
}

/**
 * Groups stored messages into what the thread shows: operator messages, submitted answers and one
 * entry per Turn. Cards are stored before the reply text of their Turn but read after it.
 */
export function conversationThread<Message extends ThreadMessage>(
  messages: Message[],
): ConversationThreadEntry<Message>[] {
  const entries: ConversationThreadEntry<Message>[] = []
  let turn: ConversationThreadTurn<Message> | undefined
  let startedAt: string | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      entries.push({
        kind: message.kind === 'clarification' ? 'answers' : 'user',
        key: message.id,
        message,
      })
      turn = undefined
      startedAt = message.createdAt
      continue
    }
    const activity =
      message.kind === 'activity'
        ? schemeAgentToolActivitySchema.safeParse(message.structuredContent)
        : undefined
    if (activity && !activity.success) continue
    if (!turn || (message.kind === 'text' && turn.reply)) {
      turn = {
        kind: 'turn',
        key: message.id,
        ...(turn ? {} : { startedAt }),
        activities: [],
        cards: [],
      }
      entries.push(turn)
    }
    const turnId = turn.turnId ?? storedTurnId(message)
    if (turnId) {
      turn.turnId = turnId
      turn.key = turnEntryKey(turnId)
    }
    if (activity) turn.activities.push(activity.data)
    else if (message.kind === 'text') turn.reply = message
    else turn.cards.push(message)
  }
  return entries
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

export function transientTurnWasPersisted(
  persistedTailAtSend: string | null | undefined,
  currentPersistedTail: string | undefined,
): boolean {
  return persistedTailAtSend !== undefined && persistedTailAtSend !== (currentPersistedTail ?? null)
}
