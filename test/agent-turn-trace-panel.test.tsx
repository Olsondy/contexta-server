import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/app/dashboard/(protected)/content-plans/actions', () => ({
  getTraceStepDetailAction: vi.fn(async () => ({})),
}))

import { AgentTurnTracePanel } from '@/components/agent/agent-turn-trace-panel'
import type { SchemeAgentTurnDto } from '@/modules/content/generation/workbench-service'

const conversationId = '3319e700-4ddf-426b-beaf-4a832b34d99c'

function turn(id: string, sequence: number, stepId: string): SchemeAgentTurnDto {
  return {
    id,
    sequence,
    userText: `第 ${sequence} 轮需求`,
    assistantText: '已记录。',
    status: 'completed',
    startedAt: '2026-10-05T12:52:23.000Z',
    activities: [],
    trace: null,
    legacyProviderTrace: null,
    knownFacts: {},
    missingFactIds: [],
    modelSelection: null,
    traceVersion: 'persistent',
    completeness: 'complete',
    contextSummary: 'Objective 1 · 继续理解与澄清',
    steps: [
      {
        id: stepId,
        sequence: 1,
        kind: 'assistant_generation',
        status: 'completed',
        title: 'Assistant Step 1',
        displayTitle: '第 1 次模型请求',
        summary: '模型返回了本步结果',
        providerCallId: 'f0f0f0f0-0000-4000-8000-000000000001',
        payloadState: 'available',
        startedAt: '2026-10-05T12:52:23.000Z',
        completedAt: '2026-10-05T12:52:40.000Z',
      },
      {
        id: `${stepId}-final`,
        sequence: 2,
        kind: 'assistant_final',
        status: 'completed',
        title: 'Assistant 最终回复',
        displayTitle: '最终回复',
        summary: '已记录。',
        providerCallId: null,
        payloadState: 'available',
        startedAt: '2026-10-05T12:52:40.000Z',
        completedAt: '2026-10-05T12:52:40.000Z',
      },
    ],
    assistantMessageId: `${id}-reply`,
    userMessageId: `${id}-user`,
    decision: {
      conclusion: {
        headline: '推荐词表',
        intent: '内容生成',
        awaiting: 'confirmation',
        missingFacts: ['指定单词'],
      },
      failure: null,
      toolCalls: [
        {
          stepId: `${stepId}-tool`,
          tool: 'get_scheme_context',
          label: '读取方案上下文',
          status: 'completed',
          input: '无参数',
          result: '已确认 0 项；还缺 学习用途',
        },
      ],
      factChanges: [
        {
          key: 'confirmed:',
          kind: 'confirmed',
          scope: null,
          items: [
            {
              factId: 'questionsPerWord',
              label: '每词题目数',
              value: '10',
              previous: '8',
              reason: null,
            },
          ],
        },
        {
          key: 'suggestion:',
          kind: 'suggestion',
          scope: null,
          items: [
            {
              factId: 'wordbookName',
              label: '词本名称',
              value: '学术阅读词汇',
              previous: null,
              reason: '根据你刚才描述的内容整理',
            },
          ],
        },
      ],
      factSummary: {
        confirmed: [
          {
            factId: 'learningPurposes',
            label: '学习用途',
            value: '学术阅读',
            previous: null,
            reason: null,
            scope: null,
          },
        ],
        adopted: 1,
        formsScheme: false,
      },
      rejections: [{ text: '生成配套视频', source: '暂不支持的请求' }],
      metrics: {
        calls: [
          {
            callId: 'call-1',
            stepId,
            label: '第 1 次请求',
            outcome: '超时',
            failed: true,
            responseHeadersMs: null,
            firstContentMs: null,
            latencyMs: 240_000,
            inputTokens: null,
            outputTokens: null,
          },
        ],
        totalLatencyMs: 240_000,
        totalInputTokens: null,
        totalOutputTokens: null,
      },
    },
  }
}

describe('Agent turn trace panel', () => {
  it('orders fact changes, rejections and run metrics around the tool calls', () => {
    const html = renderToStaticMarkup(
      <AgentTurnTracePanel
        conversationId={conversationId}
        turns={[turn('a1a1a1a1-0000-4000-8000-000000000001', 1, 'step-1')]}
        focusTurnId="a1a1a1a1-0000-4000-8000-000000000001"
        canViewModelCalls
      />,
    )

    const order = ['推荐词表', '事实变化', '系统拦截', '工具调用', '运行指标', '全部步骤'].map(
      (heading) => html.indexOf(heading),
    )
    expect(order.every((position) => position > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('已确认 · 方案共用')
    expect(html).toContain('本轮确认 1 项，采纳建议 1 项')
    expect(html).toContain('查看明细')
    expect(html).toMatch(/line-through[^>]*>8<\/span>/u)
    expect(html).toContain('已修改')
    expect(html).toContain('建议 · 待你确认')
    expect(html).toContain('根据你刚才描述的内容整理')
    expect(html).toContain('生成配套视频')
    expect(html).toContain('240.0 s')
    expect(html).toContain('两项时间都为空')

    const withoutMetrics = turn('a1a1a1a1-0000-4000-8000-000000000001', 1, 'step-1')
    if (withoutMetrics.decision)
      withoutMetrics.decision = { ...withoutMetrics.decision, metrics: null }
    const hidden = renderToStaticMarkup(
      <AgentTurnTracePanel
        conversationId={conversationId}
        turns={[withoutMetrics]}
        focusTurnId="a1a1a1a1-0000-4000-8000-000000000001"
        canViewModelCalls={false}
      />,
    )
    expect(hidden).not.toContain('运行指标')
  })

  it('opens a Turn on its decision view: conclusion, tools, then collapsed steps', () => {
    const html = renderToStaticMarkup(
      <AgentTurnTracePanel
        conversationId={conversationId}
        turns={[turn('a1a1a1a1-0000-4000-8000-000000000001', 1, 'step-1')]}
        focusTurnId="a1a1a1a1-0000-4000-8000-000000000001"
        canViewModelCalls
        onShowReply={() => {}}
      />,
    )

    const position = (text: string) => html.indexOf(text)
    expect(position('推荐词表')).toBeGreaterThan(0)
    expect(html).toContain('等待确认')
    expect(html).toContain('识别为')
    expect(html).toContain('指定单词')
    expect(html).toContain('在对话中查看回复')
    expect(position('推荐词表')).toBeLessThan(position('读取方案上下文'))
    expect(html).toContain('输入：无参数')
    expect(html).toContain('结果：已确认 0 项；还缺 学习用途')
    expect(position('读取方案上下文')).toBeLessThan(position('全部步骤'))
    expect(html).toContain('第 1 次模型请求')
    expect(html).not.toContain('Assistant Step 1')
    expect(html).not.toContain('>最终回复<')
    expect(html).not.toContain('CONTEXT')
  })

  it('shows copyable Conversation and Turn identifiers', () => {
    const html = renderToStaticMarkup(
      <AgentTurnTracePanel
        conversationId={conversationId}
        turns={[turn('a1a1a1a1-0000-4000-8000-000000000001', 1, 'step-1')]}
        canViewModelCalls
      />,
    )

    expect(html).toContain(conversationId)
    expect(html).toContain('a1a1a1a1-0000-4000-8000-000000000001')
    expect(html).toContain('aria-label="复制 Conversation ID"')
    expect(html).toContain('aria-label="复制 Turn ID"')
  })

  it('opens the Turn that contains a deep-linked Step even without a Turn identifier', () => {
    const html = renderToStaticMarkup(
      <AgentTurnTracePanel
        conversationId={conversationId}
        turns={[
          turn('a1a1a1a1-0000-4000-8000-000000000001', 1, 'step-1'),
          turn('b2b2b2b2-0000-4000-8000-000000000002', 2, 'step-2'),
        ]}
        focusStepId="step-2"
        canViewModelCalls
      />,
    )

    expect(html).toMatch(/<details id="turn-b2b2b2b2-0000-4000-8000-000000000002"[^>]*\bopen\b/u)
    expect(html).not.toMatch(
      /<details id="turn-a1a1a1a1-0000-4000-8000-000000000001"[^>]*\bopen\b/u,
    )
  })
})
