import { describe, expect, it } from 'vitest'
import {
  buildTurnDecisionView,
  type TraceToolStep,
  traceStepDisplayTitle,
} from '@/modules/content/generation/turn-decision-view'

function tool(
  kind: TraceToolStep['kind'],
  pairKey: string,
  toolName: string,
  payload: unknown,
  status: TraceToolStep['status'] = 'completed',
): TraceToolStep {
  return { id: `${pairKey}:${kind}`, kind, status, pairKey, toolName, payload }
}

const outcome = {
  intent: 'content_generate' as const,
  result: 'clarification' as const,
  facts: {},
  missingFactIds: ['targetWords'],
  unsupportedRequests: [],
}

describe('turn decision view', () => {
  it('concludes a recommendation turn and summarises the scheme context call', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome,
      presentation: {
        schemaVersion: 'agent-turn-presentation.v1',
        artifactKind: 'word_recommendation',
        intervention: 'confirmation_required',
      },
      failureSummary: null,
      toolSteps: [
        tool('tool_call', 'tool:root:get_scheme_context:1', 'get_scheme_context', {
          tool: 'get_scheme_context',
          input: {},
        }),
        tool('tool_result', 'tool:root:get_scheme_context:1', 'get_scheme_context', {
          tool: 'get_scheme_context',
          output: {
            confirmedFacts: {},
            evaluation: {
              complete: false,
              missingFactIds: ['learningPurposes', 'questionsPerWord', 'readingLength'],
            },
          },
        }),
      ],
    })

    expect(view.conclusion).toEqual({
      headline: '推荐词表',
      intent: '内容生成',
      awaiting: 'confirmation',
      missingFacts: ['指定单词'],
    })
    expect(view.toolCalls).toEqual([
      {
        stepId: 'tool:root:get_scheme_context:1:tool_result',
        tool: 'get_scheme_context',
        label: '读取方案上下文',
        status: 'completed',
        input: '无参数',
        result: '已确认 0 项；还缺 学习用途、每词题目数、阅读长度',
      },
    ])
  })

  it('summarises query and validation tools from their structured fields only', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome: {
        ...outcome,
        intent: 'wordbook_inspect',
        result: 'response_only',
        missingFactIds: [],
      },
      presentation: null,
      failureSummary: null,
      toolSteps: [
        tool('tool_call', 'a', 'get_wordbook_summary', { input: { query: '学术阅读词汇' } }),
        tool('tool_result', 'a', 'get_wordbook_summary', {
          output: { wordbook: { name: '学术阅读词汇', memberCount: 40 } },
        }),
        tool('tool_call', 'b', 'validate_scheme_draft', {
          input: { facts: { difficulty: 'B2', learningGoal: '理解词义', targetWords: null } },
        }),
        tool('tool_result', 'b', 'validate_scheme_draft', {
          output: { valid: false, missingFactIds: ['targetWords'] },
        }),
      ],
    })

    expect(view.conclusion?.headline).toBe('直接回复')
    expect(view.toolCalls.map((call) => [call.label, call.input, call.result])).toEqual([
      ['查询词本', '“学术阅读词汇”', '词本“学术阅读词汇”当前有 40 个有效成员。'],
      ['校验方案', '2 项事实', '还缺 指定单词'],
    ])
  })

  it('shows unregistered tools and unavailable payloads by name and status only', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome,
      presentation: null,
      failureSummary: null,
      toolSteps: [
        tool('tool_call', 'x', 'future_tool', { input: { secret: 'free text' } }),
        tool('tool_result', 'x', 'future_tool', { output: { note: 'model prose' } }),
        tool('tool_call', 'y', 'get_scheme_context', null),
        tool('tool_result', 'y', 'get_scheme_context', null, 'failed'),
      ],
    })

    expect(view.toolCalls).toEqual([
      expect.objectContaining({ label: 'future_tool', input: null, result: null }),
      expect.objectContaining({
        label: '读取方案上下文',
        status: 'failed',
        input: null,
        result: null,
      }),
    ])
  })

  it('reports a failed turn without inventing a conclusion', () => {
    const view = buildTurnDecisionView({
      status: 'failed',
      outcome: null,
      presentation: null,
      failureSummary: 'Provider 调用超时',
      toolSteps: [],
    })

    expect(view.conclusion).toEqual({
      headline: '本轮未完成',
      intent: null,
      awaiting: null,
      missingFacts: [],
    })
    expect(view.failure).toBe('Provider 调用超时')
    expect(
      buildTurnDecisionView({
        status: 'completed',
        outcome: null,
        presentation: null,
        failureSummary: null,
        toolSteps: [],
      }).conclusion,
    ).toBeNull()
  })

  it('titles steps by what they did instead of their sequence number', () => {
    expect(
      traceStepDisplayTitle({ kind: 'assistant_generation', title: 'Assistant Step 2' }, 2),
    ).toBe('第 2 次模型请求')
    expect(
      traceStepDisplayTitle(
        { kind: 'tool_call', title: '调用 get_scheme_context', toolName: 'get_scheme_context' },
        null,
      ),
    ).toBe('调用：读取方案上下文')
    expect(
      traceStepDisplayTitle(
        { kind: 'tool_result', title: 'future_tool 返回结果', toolName: 'future_tool' },
        null,
      ),
    ).toBe('结果：future_tool')
    expect(
      traceStepDisplayTitle({ kind: 'assistant_final', title: 'Assistant 最终回复' }, null),
    ).toBe('最终回复')
    expect(traceStepDisplayTitle({ kind: 'interruption', title: '已停止' }, null)).toBe('已停止')
  })

  it('groups the fact changes of this turn by scope with before values and suggestion reasons', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome: {
        ...outcome,
        suggestions: [
          { fieldId: 'wordbookName', value: '学术阅读词汇', reason: '根据你刚才描述的内容整理' },
        ],
      },
      presentation: null,
      failureSummary: null,
      toolSteps: [],
      factRevisions: [
        { factId: 'questionsPerWord', scopeKey: '', state: 'confirmed', value: 10 },
        {
          factId: 'difficulty',
          scopeKey: '学术阅读词汇训练',
          state: 'superseded',
          value: 'B2',
          previousValue: 'B1',
        },
        {
          factId: 'wordbookName',
          scopeKey: '学术阅读词汇训练',
          state: 'suggestion',
          value: '学术阅读词汇',
        },
        {
          factId: 'learningScenes',
          scopeKey: '学术阅读词汇训练',
          state: 'rejected',
          value: ['商务'],
        },
      ],
    })

    expect(view.factChanges.map((group) => [group.kind, group.scope])).toEqual([
      ['confirmed', '学术阅读词汇训练'],
      ['suggestion', null],
      ['rejected', '学术阅读词汇训练'],
    ])
    expect(view.factChanges[0]?.items[0]).toMatchObject({
      label: '语言难度',
      value: 'B2',
      previous: 'B1',
    })
    expect(view.factChanges[1]?.items).toEqual([
      expect.objectContaining({
        label: '词本名称',
        value: '学术阅读词汇',
        reason: '根据你刚才描述的内容整理',
      }),
    ])
    // A Fact set for the first time is the scheme's own value: counted, not listed again.
    expect(view.factSummary).toEqual({
      confirmed: [expect.objectContaining({ label: '每词题目数', value: '10', scope: null })],
      adopted: 0,
      formsScheme: false,
    })
  })

  it('counts adopted suggestions and links the scheme instead of repeating its facts', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome,
      presentation: {
        schemaVersion: 'agent-turn-presentation.v1',
        artifactKind: 'scheme',
        intervention: 'confirmation_required',
      },
      failureSummary: null,
      toolSteps: [],
      factRevisions: [
        { factId: 'questionsPerWord', scopeKey: '', state: 'confirmed', value: 10 },
        {
          factId: 'wordbookName',
          scopeKey: '',
          state: 'confirmed',
          value: '学术阅读词汇',
          previousValue: '学术阅读词汇',
          previousState: 'suggestion',
        },
      ],
    })

    expect(view.factChanges).toEqual([])
    expect(view.factSummary).toEqual({
      confirmed: [expect.objectContaining({ factId: 'questionsPerWord' })],
      adopted: 1,
      formsScheme: true,
    })
  })

  it('lists what the system did not accept: unsupported requests, invalid facts and repairs', () => {
    const view = buildTurnDecisionView({
      status: 'completed',
      outcome: { ...outcome, unsupportedRequests: ['生成配套视频', 'targetWords'] },
      presentation: null,
      failureSummary: null,
      toolSteps: [],
      repairSummaries: ['模型修复请求已返回'],
    })

    expect(view.rejections).toEqual([
      { text: '生成配套视频', source: '暂不支持的请求' },
      { text: '指定单词的取值未通过校验，没有记录', source: '系统校验' },
      { text: '模型输出未通过结构校验，已要求修复', source: '模型修复请求已返回' },
    ])
  })

  it('reports run metrics per model request with totals, only for readers who may see them', () => {
    const base = {
      status: 'failed' as const,
      outcome: null,
      presentation: null,
      failureSummary: 'Provider 调用超时',
      toolSteps: [],
    }
    const view = buildTurnDecisionView({
      ...base,
      providerCalls: [
        {
          id: 'call-1',
          stepId: 'step-1',
          status: 'succeeded',
          finishReason: 'tool-calls',
          latencyMs: 8_900,
          responseHeadersMs: 1_400,
          firstContentMs: 3_100,
          inputTokens: 6_630,
          outputTokens: 820,
        },
        {
          id: 'call-2',
          stepId: null,
          status: 'unknown',
          errorCategory: 'timeout',
          latencyMs: null,
          inputTokens: null,
          outputTokens: null,
        },
      ],
    })

    expect(view.metrics?.calls.map((call) => [call.label, call.outcome, call.failed])).toEqual([
      ['第 1 次请求', '调用工具', false],
      ['第 2 次请求', '超时', true],
    ])
    expect(view.metrics?.calls[1]).toMatchObject({ responseHeadersMs: null, firstContentMs: null })
    expect(view.metrics).toMatchObject({
      totalLatencyMs: null,
      totalInputTokens: null,
      totalOutputTokens: null,
    })
    expect(buildTurnDecisionView(base).metrics).toBeNull()
  })
})
