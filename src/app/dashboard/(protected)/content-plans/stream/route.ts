import { createUIMessageStreamResponse } from 'ai'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { apiError } from '@/lib/api-response'
import { createRequestId } from '@/lib/request-id'
import { beginConversationObjective } from '@/modules/agent/conversation-objective-service'
import { hasAdminPermission } from '@/modules/auth/roles'
import { getOptionalAdminSession } from '@/modules/auth/service'
import { appendAgentMessage } from '@/modules/content/generation/agent-facts'
import { AGENT_MESSAGE_MAX_LENGTH } from '@/modules/content/generation/agent-message-limit'
import {
  type AgentRuntimeAdapter,
  agentConversationIdHeader,
  agentRuntimeRequestSchema,
  createAgentUIStream,
} from '@/modules/content/generation/agent-runtime'
import {
  queryTurnPresentation,
  textTurnPresentation,
} from '@/modules/content/generation/agent-turn-presentation'
import { clarificationContinuationText } from '@/modules/content/generation/configurable-scheme-agent-service'
import { finishConversationTurnTrace } from '@/modules/content/generation/conversation-trace'
import { createSelectedSchemeAgentProvider } from '@/modules/content/generation/governance-runtime'
import {
  contentOperationsErrorMessage,
  presentContentOperationsResponse,
} from '@/modules/content/generation/operator-presentation'
import {
  createSchemeAgentConversation,
  prepareIntelligentSchemeAgentTurn,
} from '@/modules/content/generation/scheme-agent-service'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-provider'
import { publicTextChunks } from '@/modules/content/generation/scheme-text-chunks'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'

export const runtime = 'nodejs'

const routeInputSchema = agentRuntimeRequestSchema
  .extend({
    conversationId: z.uuid().optional(),
    mode: z.literal('content_operations'),
    idempotencyKey: z.string().trim().min(1).max(160),
    modelVersionId: z.uuid(),
    text: z.string().trim().max(AGENT_MESSAGE_MAX_LENGTH).optional(),
    /** Continues after a clarification answer instead of sending operator text. */
    continuation: z.strictObject({ answerMessageId: z.uuid() }).optional(),
  })
  .refine(
    (input) =>
      input.continuation ? Boolean(input.conversationId) && !input.text : Boolean(input.text),
    { message: '需要提供消息内容，或要继续的澄清回答' },
  )

function withConversationId(response: Response, conversationId: string | undefined) {
  if (conversationId) response.headers.set(agentConversationIdHeader, conversationId)
  return response
}

export async function POST(request: Request) {
  const session = await getOptionalAdminSession()
  if (!session) return apiError('UNAUTHORIZED', '管理员会话已失效，请重新登录。', 401)
  if (!hasAdminPermission(session.user.role, { content: ['update'] })) {
    return apiError('INSUFFICIENT_PERMISSION', '当前角色无权修改内容方案。', 403)
  }
  const rawInput = await request.json().catch(() => null)
  const parsed = routeInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    return apiError('VALIDATION_FAILED', '内容方案消息格式不正确。', 400, parsed.error.issues)
  }
  const actor: ContentActor = {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
  let createdConversationId: string | undefined
  try {
    const environment = getServerEnvironment()
    let conversationId = parsed.data.conversationId
    if (!conversationId) {
      const conversation = await createSchemeAgentConversation({}, actor)
      createdConversationId = conversation.id
      conversationId = conversation.id
    }
    const continuationOfMessageId = parsed.data.continuation?.answerMessageId
    const text = continuationOfMessageId
      ? await clarificationContinuationText(conversationId, continuationOfMessageId, actor)
      : (parsed.data.text ?? '')
    const runtimeRequest = {
      conversationId,
      mode: parsed.data.mode,
      messageId: parsed.data.messageId,
      text,
    } as const
    const selectedSchemeProvider = await createSelectedSchemeAgentProvider({
      environment: environment.APP_ENV,
      conversationId,
      turnId: parsed.data.messageId,
      modelVersionId: parsed.data.modelVersionId,
      text,
    })
    let activeObjectiveId: string | undefined
    if (createdConversationId) {
      const objective = await beginConversationObjective(conversationId, actor)
      await appendAgentMessage(
        {
          conversationId,
          objectiveId: objective.id,
          idempotencyKey: parsed.data.idempotencyKey,
          role: 'user',
          kind: 'text',
          content: text,
          modelSelection: selectedSchemeProvider.modelSelection,
          modelSelectionHash: stableGenerationHash(selectedSchemeProvider.modelSelection),
        },
        actor,
      )
      activeObjectiveId = objective.id
    }
    const prepareTurn = async (
      onActivity?: (activity: SchemeAgentToolActivity) => Promise<void> | void,
      onObjective?: (objectiveId: string) => Promise<void> | void,
    ) => {
      return prepareIntelligentSchemeAgentTurn(
        {
          conversationId: runtimeRequest.conversationId,
          messageId: runtimeRequest.messageId,
          idempotencyKey: parsed.data.idempotencyKey,
          text: runtimeRequest.text,
          modelSelection: selectedSchemeProvider.modelSelection,
          ...(continuationOfMessageId ? { continuationOfMessageId } : {}),
        },
        actor,
        selectedSchemeProvider.provider,
        request.signal,
        onActivity,
        onObjective,
      )
    }
    let prepared: Awaited<ReturnType<typeof prepareTurn>> | undefined
    const adapter: AgentRuntimeAdapter = {
      kind: selectedSchemeProvider?.provider.kind ?? 'mock',
      async *stream() {
        const activityQueue: SchemeAgentToolActivity[] = []
        let actingStarted = false
        let preparationSettled = false
        let preparationError: unknown
        let wakeQueue: (() => void) | undefined
        const preparation = prepareTurn(
          (activity) => {
            activityQueue.push(activity)
            wakeQueue?.()
            wakeQueue = undefined
          },
          (objectiveId) => {
            activeObjectiveId = objectiveId
          },
        )
          .then((result) => {
            prepared = result
          })
          .catch((error: unknown) => {
            preparationError = error
          })
          .finally(() => {
            preparationSettled = true
            wakeQueue?.()
            wakeQueue = undefined
          })
        yield { type: 'stage' as const, stage: { phase: 'understanding' as const } }
        try {
          while (!preparationSettled || activityQueue.length > 0) {
            const activity = activityQueue.shift()
            if (activity) {
              if (request.signal.aborted) break
              if (!actingStarted) {
                actingStarted = true
                yield { type: 'stage' as const, stage: { phase: 'acting' as const } }
              }
              yield { type: 'activity' as const, ...activity }
              continue
            }
            await new Promise<void>((resolve) => {
              wakeQueue = resolve
            })
          }
        } finally {
          // Never acknowledge a stopped Turn while its business finalization is still running.
          await preparation
        }
        if (request.signal.aborted) return
        if (preparationError) throw preparationError
        if (!prepared) throw new Error('Agent turn preparation did not return a result')
        const presentation =
          prepared.trace?.presentation ??
          (prepared.trace?.queryResult ? queryTurnPresentation : textTurnPresentation)
        yield {
          type: 'stage' as const,
          stage: {
            phase: 'composing' as const,
            artifactKind: presentation.artifactKind,
            intervention: presentation.intervention,
          },
        }
        for (const text of publicTextChunks(
          presentContentOperationsResponse(prepared.responseText),
        )) {
          if (request.signal.aborted) return
          yield { type: 'text_delta', text }
        }
        if (prepared.trace?.queryResult) {
          yield { type: 'query_result' as const, result: prepared.trace.queryResult }
        }
        yield {
          type: 'stage' as const,
          stage: {
            phase: 'completed' as const,
            artifactKind: presentation.artifactKind,
            intervention: presentation.intervention,
          },
        }
        yield { type: 'finish' }
      },
    }
    const stream = createAgentUIStream(adapter, runtimeRequest, request.signal, {
      async onActivity(event) {
        if (!activeObjectiveId) throw new Error('Agent activity is missing its objective')
        const activityIdentity = event.callId
          ? `${event.callId}:${event.status}:${event.sequence ?? 0}`
          : `${event.tool}:${event.status}`
        await appendAgentMessage(
          {
            conversationId,
            objectiveId: activeObjectiveId,
            idempotencyKey: `activity:${parsed.data.messageId}:${activityIdentity}`,
            role: 'tool',
            kind: 'activity',
            structuredContent: {
              tool: event.tool,
              status: event.status,
              summary: event.summary,
              ...(event.result ? { result: event.result } : {}),
              ...(event.points?.length ? { points: event.points } : {}),
              ...(event.callId ? { callId: event.callId } : {}),
              ...(event.sequence ? { sequence: event.sequence } : {}),
              ...(event.offsetMs !== undefined ? { offsetMs: event.offsetMs } : {}),
              ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
            },
          },
          actor,
        )
      },
      async onTextComplete(text, presentation) {
        if (!prepared) throw new Error('Agent turn trace is unavailable')
        const assistantMessage = await appendAgentMessage(
          {
            conversationId,
            objectiveId: prepared.objectiveId,
            idempotencyKey: `assistant:${parsed.data.messageId}`,
            role: 'assistant',
            kind: 'text',
            content: text,
            ...('trace' in prepared && prepared.trace
              ? {
                  structuredContent: {
                    ...prepared.trace,
                    ...(presentation ? { presentation } : {}),
                  },
                }
              : {}),
          },
          actor,
        )
        await finishConversationTurnTrace({
          turnTraceId: parsed.data.messageId,
          assistantMessageId: assistantMessage.id,
          text,
          status: 'completed',
        })
      },
      async onInterrupted(partialText, status) {
        if (!activeObjectiveId) return
        const fallbackText = status === 'failed' ? '本轮处理未完成，请稍后重试。' : '回复已停止。'
        const persistedText = partialText.trim() || fallbackText
        const assistantMessage = await appendAgentMessage(
          {
            conversationId,
            objectiveId: activeObjectiveId,
            idempotencyKey: `assistant:${parsed.data.messageId}`,
            role: 'assistant',
            kind: 'text',
            status: 'interrupted',
            content: persistedText,
          },
          actor,
        )
        await finishConversationTurnTrace({
          turnTraceId: parsed.data.messageId,
          assistantMessageId: assistantMessage.id,
          text: persistedText,
          status,
        })
      },
    })
    return createUIMessageStreamResponse({
      stream,
      headers: createdConversationId
        ? { [agentConversationIdHeader]: createdConversationId }
        : undefined,
    })
  } catch (error) {
    if (error instanceof ContentServiceError) {
      const status =
        error.code === 'INSUFFICIENT_PERMISSION'
          ? 403
          : error.code === 'NOT_FOUND'
            ? 404
            : error.code === 'CONFLICT'
              ? 409
              : 400
      return withConversationId(
        apiError(error.code, contentOperationsErrorMessage(error.code), status, error.fieldErrors),
        createdConversationId,
      )
    }
    return withConversationId(
      apiError('AGENT_UNAVAILABLE', '内容运营助手暂时不可用，请稍后重试。', 500),
      createdConversationId,
    )
  }
}
