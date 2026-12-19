import {
  appendAgentMessage,
  listAgentConversationMessages,
} from '@/modules/content/generation/agent-facts'
import { getConversationFactState } from '@/modules/content/generation/conversation-fact-service'
import {
  finishConversationTurnTrace,
  listConversationTurnTraces,
} from '@/modules/content/generation/conversation-trace'
import { createSelectedSchemeAgentProvider } from '@/modules/content/generation/governance-runtime'
import { prepareIntelligentSchemeAgentTurn } from '@/modules/content/generation/scheme-agent-service'
import { listSelectableSchemeTurnModels } from '@/modules/content/generation/scheme-turn-model-service'
import type { ContentActor } from '@/modules/content/service'
import { type Command, SimulatorError } from './contracts'

export async function inspectConversation(conversationId: string, actor: ContentActor) {
  const history = await listAgentConversationMessages(conversationId, actor)
  const [facts, turns] = await Promise.all([
    getConversationFactState(conversationId, actor),
    listConversationTurnTraces(conversationId, actor),
  ])
  return {
    conversationId,
    messages: history.messages,
    proposals: history.proposals,
    facts,
    turns,
  }
}

export async function sendTurn(
  input: Extract<Command, { name: 'turn' }>['input'],
  actor: ContentActor,
  signal: AbortSignal,
) {
  const history = await listAgentConversationMessages(input.conversationId, actor)
  const previous = history.messages.find((message) => message.idempotencyKey === input.messageId)
  if (previous) {
    if (previous.content !== input.text || previous.modelVersionId !== input.modelVersionId) {
      throw new SimulatorError('messageId 已用于其他输入；新消息请使用新的 UUID。')
    }
    const assistant = history.messages.find(
      (message) => message.idempotencyKey === `assistant:${input.messageId}`,
    )
    const turn = (await listConversationTurnTraces(input.conversationId, actor)).find(
      (item) => item.id === input.messageId,
    )
    return {
      data: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        replayed: true,
        assistant,
        turn,
      },
      pending: assistant?.status !== 'completed' || turn?.status !== 'completed',
    }
  }
  const model = (await listSelectableSchemeTurnModels('local', actor)).find(
    (item) => item.modelVersionId === input.modelVersionId,
  )
  if (!model || model.protocol === 'mock')
    throw new SimulatorError('请选择已登记且可用的真实对话模型。')
  const selected = await createSelectedSchemeAgentProvider({
    environment: 'local',
    conversationId: input.conversationId,
    turnId: input.messageId,
    modelVersionId: input.modelVersionId,
    text: input.text,
  })
  let objectiveId: string | undefined
  let assistantSaved = false
  try {
    const prepared = await prepareIntelligentSchemeAgentTurn(
      {
        conversationId: input.conversationId,
        messageId: input.messageId,
        text: input.text,
        idempotencyKey: input.messageId,
        modelSelection: selected.modelSelection,
      },
      actor,
      selected.provider,
      signal,
      async (activity) => {
        if (!objectiveId) throw new SimulatorError('活动缺少 Objective。')
        const identity = activity.callId
          ? `${activity.callId}:${activity.status}:${activity.sequence ?? 0}`
          : `${activity.tool}:${activity.status}`
        await appendAgentMessage(
          {
            conversationId: input.conversationId,
            objectiveId,
            idempotencyKey: `activity:${input.messageId}:${identity}`,
            role: 'tool',
            kind: 'activity',
            structuredContent: { ...activity },
          },
          actor,
        )
        process.stdout.write(
          `${JSON.stringify({ event: 'activity', tool: activity.tool, status: activity.status })}\n`,
        )
      },
      (id) => {
        objectiveId = id
      },
    )
    signal.throwIfAborted()
    const assistant = await appendAgentMessage(
      {
        conversationId: input.conversationId,
        objectiveId: prepared.objectiveId,
        idempotencyKey: `assistant:${input.messageId}`,
        role: 'assistant',
        kind: 'text',
        content: prepared.responseText,
        ...(prepared.trace ? { structuredContent: prepared.trace } : {}),
      },
      actor,
    )
    assistantSaved = true
    await finishConversationTurnTrace({
      turnTraceId: input.messageId,
      assistantMessageId: assistant.id,
      text: prepared.responseText,
      status: 'completed',
    })
    return { data: { ...input, ...prepared }, pending: false }
  } catch (error) {
    if (objectiveId && !assistantSaved) {
      const text = signal.aborted ? '回复已停止。' : '本轮处理未完成，请查看会话记录后继续。'
      const assistant = await appendAgentMessage(
        {
          conversationId: input.conversationId,
          objectiveId,
          idempotencyKey: `assistant:${input.messageId}`,
          role: 'assistant',
          kind: 'text',
          status: 'interrupted',
          content: text,
        },
        actor,
      )
      await finishConversationTurnTrace({
        turnTraceId: input.messageId,
        assistantMessageId: assistant.id,
        text,
        status: signal.aborted ? 'interrupted' : 'failed',
      })
    }
    throw error
  }
}
