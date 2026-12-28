import { describe, expect, it } from 'vitest'
import {
  conversationThread,
  persistedCompletedStages,
  persistedQueryResults,
  persistedTerminalStages,
  publicActivityLines,
  turnEntryKey,
} from '@/components/agent/agent-turn-history'
import type { SchemeAgentToolActivity } from '@/modules/content/generation/scheme-chat-contracts'

function activity(
  status: SchemeAgentToolActivity['status'],
  callId?: string,
): SchemeAgentToolActivity {
  return {
    tool: 'get_wordbook_summary',
    status,
    summary: status === 'started' ? '正在查询词本。' : '已读取词本摘要。',
    ...(callId ? { callId } : {}),
  }
}

type ProcessMessage = Parameters<typeof conversationThread>[0][number]
function message(
  id: string,
  role: ProcessMessage['role'],
  kind: ProcessMessage['kind'] = 'text',
  structuredContent: ProcessMessage['structuredContent'] = null,
): ProcessMessage {
  return {
    id,
    role,
    kind,
    structuredContent,
    status: 'completed',
    createdAt: '2026-10-05T00:00:00.000Z',
  }
}

describe('public Agent process', () => {
  it('recovers a completed text presentation without inferring transient stages', () => {
    const stages = persistedCompletedStages([
      message('user', 'user'),
      message('reply', 'assistant', 'text', {
        schemaVersion: 'scheme-agent-turn-trace.v1',
        presentation: {
          schemaVersion: 'agent-turn-presentation.v1',
          artifactKind: 'text',
          intervention: 'none',
        },
        providerTrace: {
          schemaVersion: 'scheme-agent-trace.v1',
          provider: 'mock',
          model: 'mock-model',
          requestIds: [],
          systemPolicyVersion: 'policy.v1',
          taskPromptVersion: 'task.v1',
          outputSchemaVersion: 'output.v1',
          inputHash: 'a'.repeat(64),
          renderedPromptHash: 'b'.repeat(64),
          inputTokens: 0,
          outputTokens: 0,
          costMicros: null,
          latencyMs: 0,
        },
        outcome: {
          intent: 'capability_help',
          result: 'response_only',
          facts: {},
          missingFactIds: [],
          unsupportedRequests: [],
        },
        activities: [],
      }),
    ])

    expect(stages.get('reply')).toEqual({
      phase: 'completed',
      artifactKind: 'text',
      intervention: 'none',
    })
    expect(persistedCompletedStages([message('legacy', 'assistant')]).size).toBe(0)
    expect(
      persistedCompletedStages([{ ...message('interrupted', 'assistant'), status: 'interrupted' }])
        .size,
    ).toBe(0)
  })

  it('recovers structured artifact and intervention facts without parsing reply prose', () => {
    const structuredContent = {
      schemaVersion: 'scheme-agent-turn-trace.v1',
      presentation: {
        schemaVersion: 'agent-turn-presentation.v1',
        artifactKind: 'scheme',
        intervention: 'confirmation_required',
      },
      providerTrace: {
        schemaVersion: 'scheme-agent-trace.v1',
        provider: 'mock',
        model: 'mock-model',
        requestIds: [],
        systemPolicyVersion: 'policy.v1',
        taskPromptVersion: 'task.v1',
        outputSchemaVersion: 'output.v1',
        inputHash: 'a'.repeat(64),
        renderedPromptHash: 'b'.repeat(64),
        inputTokens: 0,
        outputTokens: 0,
        costMicros: null,
        latencyMs: 0,
      },
      outcome: {
        intent: 'content_generate',
        result: 'proposal',
        facts: {},
        missingFactIds: [],
        unsupportedRequests: [],
      },
      activities: [],
    }
    const stages = persistedCompletedStages([
      message('reply', 'assistant', 'text', structuredContent),
    ])

    expect(stages.get('reply')).toEqual({
      phase: 'completed',
      artifactKind: 'scheme',
      intervention: 'confirmation_required',
    })
  })

  it('recovers failed and interrupted terminal stages from persistent Turn facts', () => {
    type Turn = Parameters<typeof persistedTerminalStages>[0][number]
    const turn = (id: string, assistantMessageId: string | null, status: Turn['status']): Turn => ({
      id,
      assistantMessageId,
      sequence: 1,
      userText: '继续',
      assistantText: null,
      status,
      startedAt: '2026-09-19T00:00:00.000Z',
      activities: [],
      trace: null,
      legacyProviderTrace: null,
      knownFacts: {},
      missingFactIds: [],
      modelSelection: null,
    })
    const stages = persistedTerminalStages([
      turn('failed-turn', 'failed-reply', 'failed'),
      turn('stopped-turn', 'stopped-reply', 'interrupted'),
      turn('complete-turn', 'complete-reply', 'completed'),
      turn('unsettled-turn', null, 'failed'),
    ])

    expect(stages.get('failed-reply')).toEqual({ phase: 'failed' })
    expect(stages.get('stopped-reply')).toEqual({ phase: 'interrupted' })
    expect(stages.has('complete-reply')).toBe(false)
    expect(stages.size).toBe(2)
  })

  it('recovers only validated structured query artifacts from completed replies', () => {
    const structuredContent = {
      schemaVersion: 'scheme-agent-turn-trace.v1',
      queryResult: {
        schemaVersion: 'agent-query-result.v1',
        variant: 'metric_summary',
        title: '当前内容准备状态',
        summary: '查询完成。',
        sourceActivityCallIds: ['get_content_statistics:1'],
        scope: '当前授权范围',
        metrics: [{ key: 'words', label: '基础词条', value: 12 }],
      },
      providerTrace: {
        schemaVersion: 'scheme-agent-trace.v1',
        provider: 'mock',
        model: 'mock-model',
        requestIds: [],
        systemPolicyVersion: 'policy.v1',
        taskPromptVersion: 'task.v1',
        outputSchemaVersion: 'output.v1',
        inputHash: 'a'.repeat(64),
        renderedPromptHash: 'b'.repeat(64),
        inputTokens: 0,
        outputTokens: 0,
        costMicros: null,
        latencyMs: 0,
      },
      outcome: {
        intent: 'content_stats',
        result: 'response_only',
        facts: {},
        missingFactIds: [],
        unsupportedRequests: [],
      },
      activities: [],
    }
    const results = persistedQueryResults([
      message('reply', 'assistant', 'text', structuredContent),
    ])

    expect(results.get('reply')).toMatchObject({
      variant: 'metric_summary',
      sourceActivityCallIds: ['get_content_statistics:1'],
    })
    expect(
      persistedQueryResults([
        {
          ...message('interrupted', 'assistant', 'text', structuredContent),
          status: 'interrupted',
        },
      ]).size,
    ).toBe(0)
  })

  it('merges one call in place and keeps its explicit public result summary', () => {
    const lines = publicActivityLines([
      activity('started', 'call-1'),
      activity('started', 'call-2'),
      { ...activity('completed', 'call-1'), result: '雅思核心词汇：320 个成员' },
      activity('failed', 'call-2'),
      activity('started', 'call-1'),
    ])
    expect(lines.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'call-1', status: 'completed' },
      { id: 'call-2', status: 'failed' },
    ])
    expect(lines[0]?.result).toBe('雅思核心词汇：320 个成员')
    expect(lines[1]?.result).toBeUndefined()
  })

  it('keeps step points and leaves background reads out of the public process', () => {
    const lines = publicActivityLines([
      {
        tool: 'get_scheme_context',
        status: 'completed',
        summary: '读取已确认的信息',
        callId: 'bg',
      },
      {
        tool: 'understand_request',
        status: 'completed',
        summary: '理解要求',
        result: '要做一本雅思写作词本',
        points: ['20 个词'],
        callId: 'understand',
        durationMs: 900,
      },
      { tool: 'next_step', status: 'completed', summary: '下一步', result: '请确认学习目标' },
    ])
    expect(lines.map((line) => line.tool)).toEqual(['understand_request', 'next_step'])
    expect(lines[0]).toMatchObject({ points: ['20 个词'], durationMs: 900 })
  })

  it('pairs legacy starts and completions without inventing missing steps', () => {
    const lines = publicActivityLines([
      activity('started'),
      activity('completed'),
      activity('started'),
    ])
    expect(lines.map((line) => line.status)).toEqual(['completed', 'started'])
    expect(publicActivityLines([])).toEqual([])
  })

  const turnsOf = (messages: ProcessMessage[]) =>
    conversationThread(messages).flatMap((entry) => (entry.kind === 'turn' ? [entry] : []))

  it('uses structured activity facts once per reply and isolates adjacent Turns', () => {
    const turns = turnsOf([
      message('user-1', 'user'),
      message('activity-1', 'tool', 'activity', activity('started', 'call-1')),
      message('activity-2', 'tool', 'activity', activity('completed', 'call-1')),
      message('proposal', 'assistant', 'proposal_reference'),
      message('reply-1', 'assistant'),
      message('user-2', 'user'),
      message('activity-3', 'tool', 'activity', activity('failed', 'call-2')),
      { ...message('reply-2', 'assistant'), status: 'interrupted' },
    ])
    expect(turns.map((turn) => turn.reply?.id)).toEqual(['reply-1', 'reply-2'])
    expect(turns[0]?.activities).toHaveLength(2)
    expect(turns[0]?.cards.map((card) => card.id)).toEqual(['proposal'])
    expect(turns[1]?.activities[0]?.status).toBe('failed')
    expect(turns[1]?.cards).toEqual([])
  })

  it('preserves unfinished activity when the public reply has not been persisted', () => {
    const [turn] = turnsOf([
      message('user', 'user'),
      message('activity', 'tool', 'activity', activity('started', 'call')),
    ])
    expect(turn?.reply).toBeUndefined()
    expect(turn?.activities[0]?.status).toBe('started')
  })

  it('ignores malformed or reasoning payloads instead of fabricating completed activity', () => {
    const thread = conversationThread([
      message('user', 'user'),
      message('invalid', 'tool', 'activity', { thinking: 'private', status: 'completed' }),
    ])
    expect(thread.map((entry) => entry.kind)).toEqual(['user'])
  })

  it('keeps one key for a Turn from its first stored step to its saved reply', () => {
    const step = {
      ...message('step', 'tool', 'activity', activity('completed', 'call')),
      idempotencyKey: 'activity:turn-1:call:completed:1',
    }
    const reply = { ...message('reply', 'assistant'), idempotencyKey: 'assistant:turn-1' }
    const before = turnsOf([message('user', 'user'), step])
    const after = turnsOf([message('user', 'user'), step, reply])
    expect(before[0]?.key).toBe(turnEntryKey('turn-1'))
    expect(after.map((turn) => turn.key)).toEqual([turnEntryKey('turn-1')])
  })

  it('starts a Turn of its own after submitted answers and dates it from them', () => {
    const answers = {
      ...message('answers', 'user', 'clarification'),
      createdAt: '2026-10-05T00:01:00.000Z',
    }
    const thread = conversationThread([
      message('ask', 'user'),
      { ...message('question', 'assistant', 'clarification') },
      { ...message('reply-1', 'assistant'), idempotencyKey: 'assistant:turn-1' },
      answers,
      { ...message('reply-2', 'assistant'), idempotencyKey: 'assistant:turn-2' },
    ])
    expect(thread.map((entry) => entry.kind)).toEqual(['user', 'turn', 'answers', 'turn'])
    expect(thread.at(-1)).toMatchObject({ turnId: 'turn-2', startedAt: answers.createdAt })
  })
})
