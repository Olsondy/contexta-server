import { and, asc, eq, inArray, lt, max, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import {
  agentConversations,
  agentConversationTracePayloads,
  agentConversationTraceSteps,
  agentConversationTurnTraces,
  agentMessages,
  generationProviderCalls,
} from '@/db/schema'
import { hasAdminPermission } from '@/modules/auth/roles'
import type { TraceToolStep } from '@/modules/content/generation/turn-decision-view'
import { type ContentActor, ContentServiceError } from '@/modules/content/service'
import {
  CONVERSATION_TRACE_SCHEMA_VERSION,
  createTraceSnapshot,
} from './conversation-trace-snapshot'

const TRACE_RETENTION_DAYS = 180

export type ConversationTraceStepKind =
  | 'assistant_generation'
  | 'tool_call'
  | 'tool_result'
  | 'repair'
  | 'assistant_final'
  | 'failure'
  | 'interruption'

export type ConversationTraceStepDto = {
  id: string
  sequence: number
  kind: ConversationTraceStepKind
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  title: string
  summary: string
  providerCallId: string | null
  payloadState: 'available' | 'truncated' | 'purged' | null
  /** Registered or raw tool name for tool steps; null for model and terminal steps. */
  toolName?: string | null
  startedAt: string
  completedAt: string | null
}

export type ConversationTraceTurnDto = {
  id: string
  sequence: number
  objectiveId: string
  userMessageId: string
  assistantMessageId: string | null
  userText: string
  assistantText: string | null
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'trace_incomplete'
  completeness: 'complete' | 'truncated' | 'purged'
  contextSummary: string
  startedAt: string
  completedAt: string | null
  steps: ConversationTraceStepDto[]
  /** Server-only tool payloads for the decision view; never sent to the browser. */
  toolSteps: TraceToolStep[]
}

export type ConversationTraceStepDetailDto = {
  schemaVersion: typeof CONVERSATION_TRACE_SCHEMA_VERSION
  conversationId: string
  turnId: string
  step: ConversationTraceStepDto
  request: unknown | null
  response: unknown | null
  requestHash: string | null
  responseHash: string | null
  requestOriginalBytes: number | null
  responseOriginalBytes: number | null
  redactions: string[]
  purgedAt: string | null
}

function traceError(message: string, code: 'VALIDATION_FAILED' | 'NOT_FOUND' | 'CONFLICT') {
  return new ContentServiceError(message, code)
}

const ensureTurnSchema = z.strictObject({
  id: z.uuid(),
  conversationId: z.uuid(),
  objectiveId: z.uuid(),
  userMessageId: z.uuid(),
  idempotencyKey: z.string().trim().min(1).max(160),
  contextSummary: z.string().trim().min(1).max(500),
  contextSnapshot: z.unknown(),
})

export async function ensureConversationTurnTrace(rawInput: unknown) {
  const parsed = ensureTurnSchema.safeParse(rawInput)
  if (!parsed.success) throw traceError('Turn 轨迹参数不正确', 'VALIDATION_FAILED')
  const input = parsed.data
  const context = createTraceSnapshot(input.contextSnapshot)
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent-trace:${input.conversationId}`}, 0))`,
    )
    const [existing] = await tx
      .select()
      .from(agentConversationTurnTraces)
      .where(eq(agentConversationTurnTraces.id, input.id))
      .limit(1)
    if (existing) {
      if (
        existing.conversationId !== input.conversationId ||
        existing.objectiveId !== input.objectiveId ||
        existing.userMessageId !== input.userMessageId
      ) {
        throw traceError('Turn 轨迹幂等标识已用于其他消息', 'CONFLICT')
      }
      return existing
    }
    const [last] = await tx
      .select({ value: max(agentConversationTurnTraces.sequence) })
      .from(agentConversationTurnTraces)
      .where(eq(agentConversationTurnTraces.conversationId, input.conversationId))
    const [turn] = await tx
      .insert(agentConversationTurnTraces)
      .values({
        id: input.id,
        conversationId: input.conversationId,
        objectiveId: input.objectiveId,
        userMessageId: input.userMessageId,
        sequence: (last?.value ?? 0) + 1,
        idempotencyKey: input.idempotencyKey,
        contextSummary: input.contextSummary,
        contextSnapshot: context.value,
        completeness: context.state === 'truncated' ? 'truncated' : 'complete',
      })
      .returning()
    if (!turn) throw traceError('创建 Turn 轨迹失败', 'CONFLICT')
    return turn
  })
}

async function nextStepSequence(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  turnTraceId: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`agent-trace-turn:${turnTraceId}`}, 0))`,
  )
  const [last] = await tx
    .select({ value: max(agentConversationTraceSteps.sequence) })
    .from(agentConversationTraceSteps)
    .where(eq(agentConversationTraceSteps.turnTraceId, turnTraceId))
  return (last?.value ?? 0) + 1
}

type ProviderCallInsert = typeof generationProviderCalls.$inferInsert

export async function recordConversationTraceProviderRequest(input: {
  turnTraceId: string
  callKey: string
  kind: 'assistant_generation' | 'repair'
  title: string
  summary: string
  request: unknown
  providerCall: ProviderCallInsert
}) {
  const request = createTraceSnapshot(input.request)
  return db.transaction(async (tx) => {
    const [existingCall] = await tx
      .select({ id: generationProviderCalls.id })
      .from(generationProviderCalls)
      .where(eq(generationProviderCalls.id, input.providerCall.id))
      .limit(1)
    if (existingCall) {
      const [existingStep] = await tx
        .select()
        .from(agentConversationTraceSteps)
        .where(eq(agentConversationTraceSteps.providerCallId, existingCall.id))
        .limit(1)
      return { providerCallId: existingCall.id, stepId: existingStep?.id ?? null }
    }
    await tx.insert(generationProviderCalls).values(input.providerCall)
    const [turn] = await tx
      .select({ id: agentConversationTurnTraces.id })
      .from(agentConversationTurnTraces)
      .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
      .limit(1)
    if (!turn) return { providerCallId: input.providerCall.id, stepId: null }
    const sequence = await nextStepSequence(tx, input.turnTraceId)
    const [step] = await tx
      .insert(agentConversationTraceSteps)
      .values({
        turnTraceId: input.turnTraceId,
        sequence,
        kind: input.kind,
        status: 'running',
        callKey: input.callKey,
        providerCallId: input.providerCall.id,
        title: input.title,
        summary: input.summary,
        startedAt: input.providerCall.startedAt,
      })
      .returning()
    if (!step) throw traceError('创建模型调用轨迹失败', 'CONFLICT')
    await tx.insert(agentConversationTracePayloads).values({
      stepId: step.id,
      state: request.state,
      requestSnapshot: request.value,
      requestHash: request.hash,
      requestOriginalBytes: request.originalBytes,
      requestStoredBytes: request.storedBytes,
      redactions: request.redactions,
    })
    await tx
      .update(generationProviderCalls)
      .set({ metadata: { ...(input.providerCall.metadata ?? {}), traceStepId: step.id } })
      .where(eq(generationProviderCalls.id, input.providerCall.id))
    if (request.state === 'truncated') {
      await tx
        .update(agentConversationTurnTraces)
        .set({ completeness: 'truncated', status: 'trace_incomplete', updatedAt: new Date() })
        .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
    }
    return { providerCallId: input.providerCall.id, stepId: step.id }
  })
}

export async function recordConversationTraceProviderResponse(input: {
  providerCallId: string
  response: unknown
  summary: string
  technical: {
    status: 'succeeded'
    supplierRequestId: string | null
    model: string
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
    reasoningTokens: number | null
    costMicros: number | null
    costCurrency: string | null
    costSource: 'estimated' | 'unknown'
    latencyMs: number
    responseHeadersMs: number | null
    firstContentMs: number | null
    finishReason: string | null
    completedAt: Date
  }
}) {
  const response = createTraceSnapshot(input.response)
  await db.transaction(async (tx) => {
    await tx
      .update(generationProviderCalls)
      .set(input.technical)
      .where(
        and(
          eq(generationProviderCalls.id, input.providerCallId),
          eq(generationProviderCalls.status, 'running'),
        ),
      )
    const [step] = await tx
      .select()
      .from(agentConversationTraceSteps)
      .where(eq(agentConversationTraceSteps.providerCallId, input.providerCallId))
      .limit(1)
    if (!step) return
    const [payload] = await tx
      .select()
      .from(agentConversationTracePayloads)
      .where(eq(agentConversationTracePayloads.stepId, step.id))
      .limit(1)
    await tx
      .update(agentConversationTracePayloads)
      .set({
        state:
          payload?.state === 'truncated' || response.state === 'truncated'
            ? 'truncated'
            : 'available',
        responseSnapshot: response.value,
        responseHash: response.hash,
        responseOriginalBytes: response.originalBytes,
        responseStoredBytes: response.storedBytes,
        redactions: [...new Set([...(payload?.redactions ?? []), ...response.redactions])],
        updatedAt: input.technical.completedAt,
      })
      .where(eq(agentConversationTracePayloads.stepId, step.id))
    await tx
      .update(agentConversationTraceSteps)
      .set({
        status: 'completed',
        summary: input.summary,
        completedAt: input.technical.completedAt,
        updatedAt: input.technical.completedAt,
      })
      .where(eq(agentConversationTraceSteps.id, step.id))
    if (payload?.state === 'truncated' || response.state === 'truncated') {
      await tx
        .update(agentConversationTurnTraces)
        .set({ completeness: 'truncated', status: 'trace_incomplete', updatedAt: new Date() })
        .where(eq(agentConversationTurnTraces.id, step.turnTraceId))
    }
  })
}

export async function recordConversationTraceProviderFailure(input: {
  providerCallId: string
  response: unknown
  summary: string
  technical: Partial<typeof generationProviderCalls.$inferInsert>
}) {
  const response = createTraceSnapshot(input.response)
  await db.transaction(async (tx) => {
    await tx
      .update(generationProviderCalls)
      .set(input.technical)
      .where(eq(generationProviderCalls.id, input.providerCallId))
    const [step] = await tx
      .select()
      .from(agentConversationTraceSteps)
      .where(eq(agentConversationTraceSteps.providerCallId, input.providerCallId))
      .limit(1)
    if (!step) return
    const [payload] = await tx
      .select()
      .from(agentConversationTracePayloads)
      .where(eq(agentConversationTracePayloads.stepId, step.id))
      .limit(1)
    await tx
      .update(agentConversationTracePayloads)
      .set({
        state:
          payload?.state === 'truncated' || response.state === 'truncated'
            ? 'truncated'
            : 'available',
        responseSnapshot: response.value,
        responseHash: response.hash,
        responseOriginalBytes: response.originalBytes,
        responseStoredBytes: response.storedBytes,
        redactions: [...new Set([...(payload?.redactions ?? []), ...response.redactions])],
        updatedAt: new Date(),
      })
      .where(eq(agentConversationTracePayloads.stepId, step.id))
    await tx
      .update(agentConversationTraceSteps)
      .set({
        status: 'failed',
        summary: input.summary,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(agentConversationTraceSteps.id, step.id))
    await tx
      .update(agentConversationTurnTraces)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(eq(agentConversationTurnTraces.id, step.turnTraceId))
  })
}

export async function markConversationTraceIncomplete(input: {
  providerCallId: string
  summary: string
}) {
  const now = new Date()
  await db.transaction(async (tx) => {
    await tx
      .update(generationProviderCalls)
      .set({
        status: 'unknown',
        errorCategory: 'trace_persistence',
        errorCode: 'TRACE_RESPONSE_PERSISTENCE_FAILED',
        errorMessage: '模型响应已返回，但脱敏轨迹未能完整保存',
        errorRetryable: false,
        completedAt: now,
      })
      .where(eq(generationProviderCalls.id, input.providerCallId))
    const [step] = await tx
      .select({
        id: agentConversationTraceSteps.id,
        turnTraceId: agentConversationTraceSteps.turnTraceId,
      })
      .from(agentConversationTraceSteps)
      .where(eq(agentConversationTraceSteps.providerCallId, input.providerCallId))
      .limit(1)
    if (!step) return
    await tx
      .update(agentConversationTraceSteps)
      .set({ status: 'failed', summary: input.summary, completedAt: now, updatedAt: now })
      .where(eq(agentConversationTraceSteps.id, step.id))
    await tx
      .update(agentConversationTurnTraces)
      .set({ status: 'trace_incomplete', updatedAt: now })
      .where(eq(agentConversationTurnTraces.id, step.turnTraceId))
  })
}

export async function markConversationTurnTraceIncomplete(turnTraceId: string) {
  await db
    .update(agentConversationTurnTraces)
    .set({ status: 'trace_incomplete', updatedAt: new Date() })
    .where(eq(agentConversationTurnTraces.id, z.uuid().parse(turnTraceId)))
}

async function appendPayloadStep(input: {
  turnTraceId: string
  callKey: string
  kind: 'tool_call' | 'tool_result'
  status: 'running' | 'completed' | 'failed'
  title: string
  summary: string
  request?: unknown
  response?: unknown
  completedAt?: Date
}) {
  const request = input.request === undefined ? null : createTraceSnapshot(input.request)
  const response = input.response === undefined ? null : createTraceSnapshot(input.response)
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: agentConversationTraceSteps.id })
      .from(agentConversationTraceSteps)
      .where(
        and(
          eq(agentConversationTraceSteps.turnTraceId, input.turnTraceId),
          eq(agentConversationTraceSteps.callKey, input.callKey),
        ),
      )
      .limit(1)
    if (existing) return
    const [turn] = await tx
      .select({ id: agentConversationTurnTraces.id })
      .from(agentConversationTurnTraces)
      .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
      .limit(1)
    if (!turn) return
    const now = input.completedAt ?? new Date()
    const sequence = await nextStepSequence(tx, input.turnTraceId)
    const [step] = await tx
      .insert(agentConversationTraceSteps)
      .values({
        turnTraceId: input.turnTraceId,
        sequence,
        kind: input.kind,
        status: input.status,
        callKey: input.callKey,
        title: input.title,
        summary: input.summary,
        startedAt: now,
        completedAt: input.status === 'running' ? null : now,
      })
      .returning()
    if (!step) return
    const state =
      request?.state === 'truncated' || response?.state === 'truncated' ? 'truncated' : 'available'
    await tx.insert(agentConversationTracePayloads).values({
      stepId: step.id,
      state,
      requestSnapshot: request?.value,
      responseSnapshot: response?.value,
      requestHash: request?.hash,
      responseHash: response?.hash,
      requestOriginalBytes: request?.originalBytes,
      requestStoredBytes: request?.storedBytes,
      responseOriginalBytes: response?.originalBytes,
      responseStoredBytes: response?.storedBytes,
      redactions: [...new Set([...(request?.redactions ?? []), ...(response?.redactions ?? [])])],
    })
    if (state === 'truncated') {
      await tx
        .update(agentConversationTurnTraces)
        .set({ completeness: 'truncated', status: 'trace_incomplete', updatedAt: now })
        .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
    }
  })
}

export async function recordConversationTraceToolCall(input: {
  turnTraceId: string
  callId: string
  toolName: string
  toolInput: unknown
}) {
  return appendPayloadStep({
    turnTraceId: input.turnTraceId,
    callKey: `tool:${input.callId}:call`,
    kind: 'tool_call',
    status: 'completed',
    title: `调用 ${input.toolName}`,
    summary: '已向受控工具提交参数',
    request: { tool: input.toolName, input: input.toolInput },
    completedAt: new Date(),
  })
}

export async function recordConversationTraceToolResult(input: {
  turnTraceId: string
  callId: string
  toolName: string
  toolOutput: unknown
  failed?: boolean
}) {
  return appendPayloadStep({
    turnTraceId: input.turnTraceId,
    callKey: `tool:${input.callId}:result`,
    kind: 'tool_result',
    status: input.failed ? 'failed' : 'completed',
    title: `${input.toolName} 返回结果`,
    summary: input.failed ? '工具执行未完成' : '工具结果已返回 Agent',
    response: { tool: input.toolName, output: input.toolOutput },
    completedAt: new Date(),
  })
}

export async function finishConversationTurnTrace(input: {
  turnTraceId: string
  assistantMessageId: string
  text: string
  status: 'completed' | 'interrupted' | 'failed'
}) {
  const response = createTraceSnapshot({ text: input.text })
  await db.transaction(async (tx) => {
    const [turn] = await tx
      .select()
      .from(agentConversationTurnTraces)
      .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
      .limit(1)
    if (!turn) return
    const callKey = `assistant-final:${input.turnTraceId}`
    const [existing] = await tx
      .select({ id: agentConversationTraceSteps.id })
      .from(agentConversationTraceSteps)
      .where(
        and(
          eq(agentConversationTraceSteps.turnTraceId, input.turnTraceId),
          eq(agentConversationTraceSteps.callKey, callKey),
        ),
      )
      .limit(1)
    const now = new Date()
    if (!existing) {
      const sequence = await nextStepSequence(tx, input.turnTraceId)
      const [step] = await tx
        .insert(agentConversationTraceSteps)
        .values({
          turnTraceId: input.turnTraceId,
          sequence,
          kind:
            input.status === 'completed'
              ? 'assistant_final'
              : input.status === 'interrupted'
                ? 'interruption'
                : 'failure',
          status: input.status,
          callKey,
          title:
            input.status === 'completed'
              ? 'Assistant 最终回复'
              : input.status === 'interrupted'
                ? '回复已停止'
                : '回复未完成',
          summary: input.text.slice(0, 500),
          startedAt: now,
          completedAt: now,
        })
        .returning()
      if (step) {
        await tx.insert(agentConversationTracePayloads).values({
          stepId: step.id,
          state: response.state,
          responseSnapshot: response.value,
          responseHash: response.hash,
          responseOriginalBytes: response.originalBytes,
          responseStoredBytes: response.storedBytes,
          redactions: response.redactions,
        })
      }
    }
    const preserveIncomplete = turn.status === 'trace_incomplete' || response.state === 'truncated'
    await tx
      .update(agentConversationTurnTraces)
      .set({
        assistantMessageId: input.assistantMessageId,
        status: preserveIncomplete ? 'trace_incomplete' : input.status,
        completeness:
          turn.completeness === 'truncated' || response.state === 'truncated'
            ? 'truncated'
            : turn.completeness,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(agentConversationTurnTraces.id, input.turnTraceId))
  })
}

function assertTraceRead(actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看会话轨迹', 'INSUFFICIENT_PERMISSION')
  }
}

export async function listConversationTurnTraces(
  conversationId: string,
  actor: ContentActor,
): Promise<ConversationTraceTurnDto[]> {
  assertTraceRead(actor)
  const id = z.uuid().safeParse(conversationId)
  if (!id.success) throw traceError('Conversation 标识不正确', 'VALIDATION_FAILED')
  const [conversation] = await db
    .select({ id: agentConversations.id })
    .from(agentConversations)
    .where(eq(agentConversations.id, id.data))
    .limit(1)
  if (!conversation) throw traceError('Conversation 不存在', 'NOT_FOUND')
  const turns = await db
    .select({
      id: agentConversationTurnTraces.id,
      sequence: agentConversationTurnTraces.sequence,
      objectiveId: agentConversationTurnTraces.objectiveId,
      userMessageId: agentConversationTurnTraces.userMessageId,
      assistantMessageId: agentConversationTurnTraces.assistantMessageId,
      status: agentConversationTurnTraces.status,
      completeness: agentConversationTurnTraces.completeness,
      contextSummary: agentConversationTurnTraces.contextSummary,
      startedAt: agentConversationTurnTraces.startedAt,
      completedAt: agentConversationTurnTraces.completedAt,
    })
    .from(agentConversationTurnTraces)
    .where(eq(agentConversationTurnTraces.conversationId, id.data))
    .orderBy(asc(agentConversationTurnTraces.sequence))
  if (!turns.length) return []
  const messageIds = turns.flatMap((turn) =>
    turn.assistantMessageId ? [turn.userMessageId, turn.assistantMessageId] : [turn.userMessageId],
  )
  const [messages, steps] = await Promise.all([
    db
      .select({ id: agentMessages.id, content: agentMessages.content })
      .from(agentMessages)
      .where(inArray(agentMessages.id, messageIds)),
    db
      .select({
        id: agentConversationTraceSteps.id,
        turnTraceId: agentConversationTraceSteps.turnTraceId,
        sequence: agentConversationTraceSteps.sequence,
        kind: agentConversationTraceSteps.kind,
        status: agentConversationTraceSteps.status,
        title: agentConversationTraceSteps.title,
        summary: agentConversationTraceSteps.summary,
        providerCallId: agentConversationTraceSteps.providerCallId,
        callKey: agentConversationTraceSteps.callKey,
        startedAt: agentConversationTraceSteps.startedAt,
        completedAt: agentConversationTraceSteps.completedAt,
        payloadState: agentConversationTracePayloads.state,
        // Tool payloads are small and feed the decision view; model payloads stay on demand.
        toolRequest: sql<unknown>`case when ${agentConversationTraceSteps.kind} = 'tool_call' then ${agentConversationTracePayloads.requestSnapshot} end`,
        toolResponse: sql<unknown>`case when ${agentConversationTraceSteps.kind} = 'tool_result' then ${agentConversationTracePayloads.responseSnapshot} end`,
      })
      .from(agentConversationTraceSteps)
      .leftJoin(
        agentConversationTracePayloads,
        eq(agentConversationTracePayloads.stepId, agentConversationTraceSteps.id),
      )
      .where(
        inArray(
          agentConversationTraceSteps.turnTraceId,
          turns.map((turn) => turn.id),
        ),
      )
      .orderBy(
        asc(agentConversationTraceSteps.turnTraceId),
        asc(agentConversationTraceSteps.sequence),
      ),
  ])
  const messagesById = new Map(messages.map((message) => [message.id, message.content]))
  const stepsByTurn = new Map<string, ConversationTraceStepDto[]>()
  const toolStepsByTurn = new Map<string, TraceToolStep[]>()
  for (const step of steps) {
    const isTool = step.kind === 'tool_call' || step.kind === 'tool_result'
    const payload = isTool ? (step.toolRequest ?? step.toolResponse ?? null) : null
    const payloadTool = (payload as { tool?: unknown } | null)?.tool
    const toolName = isTool
      ? typeof payloadTool === 'string'
        ? payloadTool
        : step.title.replace(/^调用 /u, '').replace(/ 返回结果$/u, '')
      : null
    if (isTool && toolName) {
      const toolSteps = toolStepsByTurn.get(step.turnTraceId) ?? []
      toolSteps.push({
        id: step.id,
        kind: step.kind as 'tool_call' | 'tool_result',
        status: step.status,
        pairKey: (step.callKey ?? step.id).replace(/:(call|result)$/u, ''),
        toolName,
        payload: step.payloadState === 'available' ? payload : null,
      })
      toolStepsByTurn.set(step.turnTraceId, toolSteps)
    }
    const values = stepsByTurn.get(step.turnTraceId) ?? []
    values.push({
      id: step.id,
      sequence: step.sequence,
      kind: step.kind,
      status: step.status,
      title: step.title,
      summary: step.summary,
      providerCallId: step.providerCallId,
      payloadState: step.payloadState,
      toolName,
      startedAt: step.startedAt.toISOString(),
      completedAt: step.completedAt?.toISOString() ?? null,
    })
    stepsByTurn.set(step.turnTraceId, values)
  }
  return turns.map((turn) => ({
    id: turn.id,
    sequence: turn.sequence,
    objectiveId: turn.objectiveId,
    userMessageId: turn.userMessageId,
    assistantMessageId: turn.assistantMessageId,
    userText: messagesById.get(turn.userMessageId) ?? '用户消息不可用',
    assistantText: turn.assistantMessageId
      ? (messagesById.get(turn.assistantMessageId) ?? null)
      : null,
    status: turn.status,
    completeness: turn.completeness,
    contextSummary: turn.contextSummary,
    startedAt: turn.startedAt.toISOString(),
    completedAt: turn.completedAt?.toISOString() ?? null,
    steps: stepsByTurn.get(turn.id) ?? [],
    toolSteps: toolStepsByTurn.get(turn.id) ?? [],
  }))
}

const detailInputSchema = z.strictObject({ conversationId: z.uuid(), stepId: z.uuid() })

export async function getConversationTraceStepDetail(
  rawInput: unknown,
  actor: ContentActor,
): Promise<ConversationTraceStepDetailDto> {
  assertTraceRead(actor)
  const parsed = detailInputSchema.safeParse(rawInput)
  if (!parsed.success) throw traceError('轨迹 Step 参数不正确', 'VALIDATION_FAILED')
  const [row] = await db
    .select({
      conversationId: agentConversationTurnTraces.conversationId,
      turnId: agentConversationTurnTraces.id,
      stepId: agentConversationTraceSteps.id,
      sequence: agentConversationTraceSteps.sequence,
      kind: agentConversationTraceSteps.kind,
      status: agentConversationTraceSteps.status,
      title: agentConversationTraceSteps.title,
      summary: agentConversationTraceSteps.summary,
      providerCallId: agentConversationTraceSteps.providerCallId,
      startedAt: agentConversationTraceSteps.startedAt,
      completedAt: agentConversationTraceSteps.completedAt,
      payloadState: agentConversationTracePayloads.state,
      request: agentConversationTracePayloads.requestSnapshot,
      response: agentConversationTracePayloads.responseSnapshot,
      requestHash: agentConversationTracePayloads.requestHash,
      responseHash: agentConversationTracePayloads.responseHash,
      requestOriginalBytes: agentConversationTracePayloads.requestOriginalBytes,
      responseOriginalBytes: agentConversationTracePayloads.responseOriginalBytes,
      redactions: agentConversationTracePayloads.redactions,
      purgedAt: agentConversationTracePayloads.purgedAt,
    })
    .from(agentConversationTraceSteps)
    .innerJoin(
      agentConversationTurnTraces,
      eq(agentConversationTurnTraces.id, agentConversationTraceSteps.turnTraceId),
    )
    .leftJoin(
      agentConversationTracePayloads,
      eq(agentConversationTracePayloads.stepId, agentConversationTraceSteps.id),
    )
    .where(
      and(
        eq(agentConversationTraceSteps.id, parsed.data.stepId),
        eq(agentConversationTurnTraces.conversationId, parsed.data.conversationId),
      ),
    )
    .limit(1)
  if (!row) throw traceError('轨迹 Step 不存在', 'NOT_FOUND')
  return {
    schemaVersion: CONVERSATION_TRACE_SCHEMA_VERSION,
    conversationId: row.conversationId,
    turnId: row.turnId,
    step: {
      id: row.stepId,
      sequence: row.sequence,
      kind: row.kind,
      status: row.status,
      title: row.title,
      summary: row.summary,
      providerCallId: row.providerCallId,
      payloadState: row.payloadState,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    },
    request: row.request,
    response: row.response,
    requestHash: row.requestHash,
    responseHash: row.responseHash,
    requestOriginalBytes: row.requestOriginalBytes,
    responseOriginalBytes: row.responseOriginalBytes,
    redactions: row.redactions ?? [],
    purgedAt: row.purgedAt?.toISOString() ?? null,
  }
}

export async function purgeArchivedConversationTracePayloads(input?: {
  now?: Date
  batchSize?: number
  conversationId?: string
}) {
  const now = input?.now ?? new Date()
  const batchSize = Math.min(500, Math.max(1, input?.batchSize ?? 100))
  const conversationId = input?.conversationId ? z.uuid().parse(input.conversationId) : undefined
  const cutoff = new Date(now.getTime() - TRACE_RETENTION_DAYS * 24 * 60 * 60 * 1_000)
  const candidates = await db
    .select({
      payloadId: agentConversationTracePayloads.id,
      turnTraceId: agentConversationTraceSteps.turnTraceId,
    })
    .from(agentConversationTracePayloads)
    .innerJoin(
      agentConversationTraceSteps,
      eq(agentConversationTraceSteps.id, agentConversationTracePayloads.stepId),
    )
    .innerJoin(
      agentConversationTurnTraces,
      eq(agentConversationTurnTraces.id, agentConversationTraceSteps.turnTraceId),
    )
    .innerJoin(
      agentConversations,
      eq(agentConversations.id, agentConversationTurnTraces.conversationId),
    )
    .where(
      and(
        ne(agentConversationTracePayloads.state, 'purged'),
        lt(agentConversations.archivedAt, cutoff),
        conversationId ? eq(agentConversations.id, conversationId) : undefined,
      ),
    )
    .orderBy(asc(agentConversationTracePayloads.updatedAt))
    .limit(batchSize)
  if (!candidates.length) return { purged: 0, hasMore: false }
  const payloadIds = candidates.map((item) => item.payloadId)
  const turnIds = [...new Set(candidates.map((item) => item.turnTraceId))]
  await db.transaction(async (tx) => {
    await tx
      .update(agentConversationTracePayloads)
      .set({
        state: 'purged',
        requestSnapshot: null,
        responseSnapshot: null,
        purgedAt: now,
        updatedAt: now,
      })
      .where(inArray(agentConversationTracePayloads.id, payloadIds))
    await tx
      .update(agentConversationTurnTraces)
      .set({ completeness: 'purged', updatedAt: now })
      .where(inArray(agentConversationTurnTraces.id, turnIds))
  })
  return { purged: candidates.length, hasMore: candidates.length === batchSize }
}

/** A stopped transport is recoverable only after the final assistant message and trace commit. */
export async function getConversationTurnSettlement(rawInput: unknown, actor: ContentActor) {
  if (!hasAdminPermission(actor.role, { content: ['read'] })) {
    throw new ContentServiceError('当前角色无权查看会话', 'INSUFFICIENT_PERMISSION')
  }
  const input = z
    .strictObject({ turnId: z.uuid(), conversationId: z.uuid().optional() })
    .parse(rawInput)
  const [turn] = await db
    .select({
      conversationId: agentConversationTurnTraces.conversationId,
      completedAt: agentConversationTurnTraces.completedAt,
      assistantMessageId: agentConversationTurnTraces.assistantMessageId,
    })
    .from(agentConversationTurnTraces)
    .innerJoin(
      agentConversations,
      eq(agentConversations.id, agentConversationTurnTraces.conversationId),
    )
    .where(
      and(
        eq(agentConversationTurnTraces.id, input.turnId),
        input.conversationId
          ? eq(agentConversationTurnTraces.conversationId, input.conversationId)
          : undefined,
        eq(agentConversations.mode, 'content_operations'),
        sql`${agentConversations.archivedAt} is null`,
      ),
    )
    .limit(1)
  return {
    state:
      turn?.completedAt && turn.assistantMessageId ? ('settled' as const) : ('pending' as const),
    ...(turn ? { conversationId: turn.conversationId } : {}),
  }
}
