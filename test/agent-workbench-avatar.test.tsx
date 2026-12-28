import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { AgentWorkbench, preferredTurnModelVersionId } from '@/components/agent/agent-workbench'
import type { ContextaAgentUIMessage } from '@/modules/content/generation/agent-runtime'
import type { SchemeWorkbenchDto } from '@/modules/content/generation/workbench-service'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }))
const chatState = vi.hoisted(() => ({ messages: [] as ContextaAgentUIMessage[], status: 'ready' }))
vi.mock('@ai-sdk/react', () => ({
  useChat: () => ({ messages: chatState.messages, status: chatState.status, setMessages: vi.fn() }),
}))
vi.mock('@/app/dashboard/(protected)/content-plans/actions', () => ({
  applySchemeProposalAction: vi.fn(),
  archiveSchemeConversationAction: vi.fn(),
  getConversationTurnSettlementAction: vi.fn(),
  rejectSchemeProposalAction: vi.fn(),
  submitClarificationAnswersAction: vi.fn(),
  getConversationArtifactBatchAction: vi.fn(),
  getTraceStepDetailAction: vi.fn(),
}))

it.each([null, 'ready', 'streaming', 'new-turn'] as const)(
  'renders saved history as static on the first render (cached stream: %s)',
  (cached) => {
    chatState.status = cached === 'new-turn' ? 'streaming' : (cached ?? 'ready')
    chatState.messages = cached
      ? [
          {
            id: cached === 'new-turn' ? 'next-turn' : 'turn',
            role: 'user',
            parts: [{ type: 'text', text: '帮我做一本雅思词本' }],
          },
          {
            id: 'stream-reply',
            role: 'assistant',
            parts: [
              { type: 'text', text: '已明确：做一本用于雅思词汇训练的词本。' },
              {
                type: 'data-stage',
                data: {
                  phase: 'completed',
                  artifactKind: 'clarification',
                  intervention: 'input_required',
                },
              },
            ],
          },
        ]
      : []
    const createdAt = '2026-10-21T15:54:00.000Z'
    const data: SchemeWorkbenchDto = {
      mode: 'content_operations',
      tasks: { total: 0, batches: [] },
      canWrite: true,
      canApprove: true,
      canViewModelCalls: false,
      models: [],
      lastUsedModelVersionId: null,
      executionModels: [],
      audioOptions: null,
      productionCandidates: [],
      schemes: [],
      conversations: [],
      selectedScheme: null,
      selectedConversation: {
        id: 'conversation',
        title: '雅思词本',
        customTitle: null,
        targetId: null,
        configurationHash: 'hash',
        updatedAt: createdAt,
      },
      objectives: [
        {
          id: 'objective',
          sequence: 1,
          intentKey: null,
          recipeKey: null,
          status: 'clarifying',
          outcomeType: null,
          outcomeRef: null,
          createdAt,
          resolvedAt: null,
        },
      ],
      facts: [],
      agentTurns: [],
      proposals: [],
      messages: [
        {
          id: 'user',
          objectiveId: 'objective',
          sequence: 1,
          role: 'user',
          kind: 'text',
          status: 'completed',
          content: '帮我做一本雅思词本',
          structuredContent: null,
          modelSelection: null,
          modelSelectionHash: null,
          createdAt,
        },
        {
          id: 'questions',
          objectiveId: 'objective',
          sequence: 2,
          role: 'assistant',
          kind: 'clarification',
          status: 'completed',
          content: null,
          modelSelection: null,
          modelSelectionHash: null,
          createdAt,
          structuredContent: {
            schemaVersion: 'scheme-clarification.v5',
            questionSetId: '6ce88091-f900-4b2a-9995-5388144142c0',
            questions: [
              {
                id: 'learningGoal@雅思',
                factId: 'learningGoal',
                purpose: '雅思',
                label: '雅思 · 用途说明',
                prompt: '请确认雅思词汇训练的用途说明。',
                guidance: '选择内容侧重点。',
                required: true,
                answerOptions: [],
                allowCustomAnswer: true,
                customAnswerLabel: '自行填写',
              },
            ],
          },
        },
        {
          id: 'reply',
          idempotencyKey: 'assistant:turn',
          objectiveId: 'objective',
          sequence: 3,
          role: 'assistant',
          kind: 'text',
          status: 'completed',
          content: '已明确：做一本用于雅思词汇训练的词本。',
          structuredContent: null,
          modelSelection: null,
          modelSelectionHash: null,
          createdAt,
        },
      ],
    }
    const html = renderToStaticMarkup(<AgentWorkbench data={data} />)
    if (chatState.status === 'ready') {
      expect(html).toContain('需要补充信息')
      expect(html).toContain('请确认雅思词汇训练的用途说明。')
    }
    expect(html).toContain('已明确：做一本用于雅思词汇训练的词本。')
    const avatars = html.match(/<svg[^>]*data-slot="assistant-avatar"[^>]*>/gu)
    expect(avatars).toHaveLength(1)
    // Only a Turn started on this page makes the resident avatar move.
    expect(avatars?.[0]).toContain('data-state="input" data-animated="false"')
    const savedTurn = html.slice(html.indexOf('已明确：'))
    expect(savedTurn).toContain('等待你补充信息')
    expect(html.match(/data-slot="agent-turn"/gu)).toHaveLength(cached === 'new-turn' ? 2 : 1)
  },
)

it('starts the composer on the conversation model, then the last used one, then the first', () => {
  const model = (modelVersionId: string) =>
    ({ modelVersionId }) as SchemeWorkbenchDto['models'][number]
  const turn = (modelVersionId: string) =>
    ({ modelSelection: { modelVersionId } }) as SchemeWorkbenchDto['messages'][number]
  const models = [model('first'), model('recent'), model('conversation')]

  expect(
    preferredTurnModelVersionId({
      models,
      messages: [
        turn('recent'),
        turn('conversation'),
        {} as SchemeWorkbenchDto['messages'][number],
      ],
      lastUsedModelVersionId: 'recent',
    }),
  ).toBe('conversation')
  expect(
    preferredTurnModelVersionId({
      models,
      messages: [turn('retired')],
      lastUsedModelVersionId: 'recent',
    }),
  ).toBe('recent')
  expect(
    preferredTurnModelVersionId({ models, messages: [], lastUsedModelVersionId: 'retired' }),
  ).toBe('first')
  expect(
    preferredTurnModelVersionId({ models: [], messages: [], lastUsedModelVersionId: null }),
  ).toBe('')
})
