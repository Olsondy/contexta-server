import { createUIMessageStream, tool, type UIMessage } from 'ai'
import { z } from 'zod'
import {
  type AgentProposalKind,
  type AgentToolName,
  type AgentWorkMode,
  agentProposalKinds,
  agentProposalKindsByMode,
  agentToolNames,
  agentToolNamesByMode,
  agentWorkModes,
} from './agent-contracts'
import { type AgentQueryResult, agentQueryResultSchema } from './agent-query-result'
import { type AgentTurnPresentation, agentTurnStageSchema } from './agent-turn-presentation'

export type { AgentProposalKind, AgentToolName, AgentWorkMode }
export { agentToolNames, agentWorkModes }

export const agentConversationIdHeader = 'x-contexta-conversation-id'

export const agentRuntimeRequestSchema = z.strictObject({
  conversationId: z.uuid(),
  mode: z.enum(agentWorkModes),
  messageId: z.uuid(),
  text: z.string().trim().min(1).max(20_000),
})

export const agentRuntimeEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text_delta'), text: z.string() }),
  z.strictObject({ type: z.literal('stage'), stage: agentTurnStageSchema }),
  z.strictObject({ type: z.literal('query_result'), result: agentQueryResultSchema }),
  z.strictObject({
    type: z.literal('activity'),
    tool: z.enum(agentToolNames),
    status: z.enum(['started', 'completed', 'failed']),
    summary: z.string().trim().min(1).max(500),
    result: z.string().trim().min(1).max(500).optional(),
    callId: z.string().trim().min(1).max(160).optional(),
    sequence: z.number().int().positive().optional(),
    offsetMs: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('proposal'),
    proposalId: z.uuid(),
    kind: z.enum(agentProposalKinds),
  }),
  z.strictObject({ type: z.literal('finish') }),
])

export type AgentRuntimeRequest = z.infer<typeof agentRuntimeRequestSchema>
export type AgentRuntimeEvent = z.infer<typeof agentRuntimeEventSchema>
export type AgentTurnTerminalStatus = 'failed' | 'interrupted'

export interface AgentRuntimeAdapter {
  readonly kind: 'mock' | 'provider'
  stream(request: AgentRuntimeRequest, signal?: AbortSignal): AsyncIterable<AgentRuntimeEvent>
}

export function allowedAgentTools(mode: AgentWorkMode): readonly string[] {
  return agentToolNamesByMode[mode]
}

export function assertAllowedAgentTool(mode: AgentWorkMode, toolName: string): AgentToolName {
  const allowed = agentToolNamesByMode[mode] as readonly string[]
  if (!allowed.includes(toolName)) {
    throw new Error(`Agent tool is not allowed for ${mode}: ${toolName}`)
  }
  return toolName as AgentToolName
}

export function assertAllowedAgentProposalKind(
  mode: AgentWorkMode,
  proposalKind: string,
): AgentProposalKind {
  const allowed = agentProposalKindsByMode[mode] as readonly string[]
  if (!allowed.includes(proposalKind)) {
    throw new Error(`Agent proposal is not allowed for ${mode}: ${proposalKind}`)
  }
  return proposalKind as AgentProposalKind
}

const agentToolDescriptions = Object.fromEntries(
  agentToolNames.map((name) => [name, `Contexta controlled Agent tool: ${name}`]),
) as Record<AgentToolName, string>

export function aiSdkToolsForMode(mode: AgentWorkMode) {
  return Object.fromEntries(
    allowedAgentTools(mode).map((name) => [
      name,
      tool({
        description: agentToolDescriptions[name as AgentToolName],
        inputSchema: z.strictObject({
          targetId: z.string().trim().min(1).max(160).optional(),
        }),
      }),
    ]),
  )
}

export class MockAgentRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind = 'mock' as const

  constructor(environment: { APP_ENV: string; CONTENT_GENERATION_MOCK: boolean }) {
    assertMockAgentRuntimeAllowed(environment)
  }

  async *stream(
    rawRequest: AgentRuntimeRequest,
    signal?: AbortSignal,
  ): AsyncIterable<AgentRuntimeEvent> {
    const request = agentRuntimeRequestSchema.parse(rawRequest)
    if (signal?.aborted) return
    yield {
      type: 'activity',
      tool: assertAllowedAgentTool(request.mode, 'get_scheme_context'),
      status: 'completed',
      summary: '已读取当前工作对象的结构化摘要。',
    }
    if (signal?.aborted) return
    yield {
      type: 'text_delta',
      text: '当前为 Mock-backed Agent，仅验证受控对话、工具白名单和提案协议。',
    }
    yield { type: 'finish' }
  }
}

export type ContextaAgentUIMessage = UIMessage<
  {
    conversationId: string
    persistedMessageId: string
    interrupted: boolean
  },
  {
    activity: {
      tool: AgentToolName
      status: 'started' | 'completed' | 'failed'
      summary: string
      result?: string
      callId?: string
      sequence?: number
      offsetMs?: number
      durationMs?: number
    }
    stage: z.infer<typeof agentTurnStageSchema>
    queryResult: AgentQueryResult
    proposal: {
      proposalId: string
      kind: AgentProposalKind
    }
  }
>

export function createAgentUIStream(
  adapter: AgentRuntimeAdapter,
  rawRequest: AgentRuntimeRequest,
  signal?: AbortSignal,
  hooks: {
    onActivity?: (event: Extract<AgentRuntimeEvent, { type: 'activity' }>) => Promise<void>
    onProposal?: (event: Extract<AgentRuntimeEvent, { type: 'proposal' }>) => Promise<void>
    onTextComplete?: (text: string, presentation?: AgentTurnPresentation) => Promise<void>
    onInterrupted?: (partialText: string, status: AgentTurnTerminalStatus) => Promise<void>
  } = {},
) {
  const request = agentRuntimeRequestSchema.parse(rawRequest)
  return createUIMessageStream<ContextaAgentUIMessage>({
    execute: async ({ writer }) => {
      const textId = `agent-text-${request.messageId}`
      let textStarted = false
      let completeText = ''
      let finished = false
      let terminalStatus: AgentTurnTerminalStatus | undefined
      let streamError: unknown
      let completedPresentation: AgentTurnPresentation | undefined
      let completedStage: z.infer<typeof agentTurnStageSchema> | undefined
      try {
        for await (const rawEvent of adapter.stream(request, signal)) {
          signal?.throwIfAborted()
          const event = agentRuntimeEventSchema.parse(rawEvent)
          if (event.type === 'text_delta') {
            if (!textStarted) {
              writer.write({ type: 'text-start', id: textId })
              textStarted = true
            }
            completeText += event.text
            writer.write({ type: 'text-delta', id: textId, delta: event.text })
          } else if (event.type === 'stage') {
            if (event.stage.phase === 'completed') {
              completedPresentation = {
                schemaVersion: 'agent-turn-presentation.v1',
                artifactKind: event.stage.artifactKind,
                intervention: event.stage.intervention,
              }
              completedStage = event.stage
            } else {
              writer.write({ type: 'data-stage', data: event.stage })
            }
          } else if (event.type === 'query_result') {
            writer.write({ type: 'data-queryResult', data: event.result })
          } else if (event.type === 'activity') {
            const allowedTool = assertAllowedAgentTool(request.mode, event.tool)
            await hooks.onActivity?.(event)
            signal?.throwIfAborted()
            writer.write({
              type: 'data-activity',
              data: {
                tool: allowedTool,
                status: event.status,
                summary: event.summary,
                ...(event.result ? { result: event.result } : {}),
                ...(event.callId ? { callId: event.callId } : {}),
                ...(event.sequence ? { sequence: event.sequence } : {}),
                ...(event.offsetMs !== undefined ? { offsetMs: event.offsetMs } : {}),
                ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
              },
            })
          } else if (event.type === 'proposal') {
            const allowedKind = assertAllowedAgentProposalKind(request.mode, event.kind)
            await hooks.onProposal?.(event)
            signal?.throwIfAborted()
            writer.write({
              type: 'data-proposal',
              data: { proposalId: event.proposalId, kind: allowedKind },
            })
          } else if (event.type === 'finish') {
            finished = true
          }
        }
        if (!signal?.aborted && !finished) {
          throw new Error('Agent stream ended without a finish event')
        }
      } catch (error) {
        terminalStatus = signal?.aborted ? 'interrupted' : 'failed'
        streamError = error
      } finally {
        if (textStarted) writer.write({ type: 'text-end', id: textId })
        if (signal?.aborted) terminalStatus = 'interrupted'
        if (terminalStatus) {
          writer.write({ type: 'data-stage', data: { phase: terminalStatus } })
          await hooks.onInterrupted?.(completeText, terminalStatus)
        } else if (finished && completeText) {
          if (completedStage) writer.write({ type: 'data-stage', data: completedStage })
          await hooks.onTextComplete?.(completeText, completedPresentation)
        }
      }
      if (streamError && terminalStatus === 'failed') throw streamError
    },
    onError: () => '本轮处理未完成，请从服务端持久化会话恢复。',
  })
}

export function assertMockAgentRuntimeAllowed(environment: {
  APP_ENV: string
  CONTENT_GENERATION_MOCK: boolean
}): void {
  if (environment.APP_ENV === 'production' || !environment.CONTENT_GENERATION_MOCK) {
    throw new Error('Mock-backed Agent runtime is disabled by the server environment')
  }
}
