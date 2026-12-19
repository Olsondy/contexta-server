import { describe, expect, it } from 'vitest'
import {
  agentQueryResultSchema,
  buildAgentQueryResult,
} from '@/modules/content/generation/agent-query-result'

const callIds = ['get_content:call-1']

describe('Agent structured query results', () => {
  it('builds a bounded wordbook entity summary from trusted Tool facts', () => {
    const result = buildAgentQueryResult({
      tool: 'get_wordbook_summary',
      summary: '词本“核心词汇”当前有 320 个有效成员。',
      sourceActivityCallIds: callIds,
      result: {
        status: 'found',
        wordbook: {
          id: '00000000-0000-4000-8000-000000000001',
          code: 'core-words',
          name: '核心词汇',
          description: '用于日常内容生产。',
          archived: false,
          memberCount: 320,
          contentStatus: { draft: 20, inReview: 6, approved: 240 },
        },
      },
    })

    expect(result).toMatchObject({
      schemaVersion: 'agent-query-result.v1',
      variant: 'entity_summary',
      title: '核心词汇',
      sourceActivityCallIds: callIds,
      entity: { code: 'core-words', archived: false },
    })
  })

  it('builds labeled metric and task-status summaries', () => {
    const metrics = buildAgentQueryResult({
      tool: 'get_content_statistics',
      summary: '当前内容统计已完成。',
      sourceActivityCallIds: callIds,
      result: {
        status: 'found',
        scope: '当前环境全部未归档基础词条',
        statistics: { words: 1284, draft: 218, inReview: 46, approved: 792 },
        definitions: { words: '未归档基础词条数' },
      },
    })
    const task = buildAgentQueryResult({
      tool: 'get_task_summary',
      summary: '任务当前正在执行。',
      sourceActivityCallIds: ['get_task_summary:call-2'],
      result: {
        status: 'found',
        task: {
          id: '00000000-0000-4000-8000-000000000002',
          name: '核心词汇批次',
          status: 'running',
          model: 'DeepSeek V4',
          total: 30,
          queued: 8,
          running: 2,
          succeeded: 19,
          failed: 1,
        },
      },
    })

    expect(metrics).toMatchObject({
      variant: 'metric_summary',
      metrics: expect.arrayContaining([
        expect.objectContaining({ key: 'words', label: '基础词条', value: 1284 }),
      ]),
    })
    expect(task).toMatchObject({
      variant: 'status_summary',
      status: { value: 'running', label: '执行中', tone: 'warning' },
      metrics: expect.arrayContaining([expect.objectContaining({ key: 'succeeded', value: 19 })]),
    })
  })

  it('falls back instead of fabricating malformed, missing or untraceable results', () => {
    expect(
      buildAgentQueryResult({
        tool: 'get_content_statistics',
        summary: '没有数据。',
        sourceActivityCallIds: callIds,
        result: { status: 'not_found' },
      }),
    ).toBeUndefined()
    expect(
      buildAgentQueryResult({
        tool: 'get_content_statistics',
        summary: '没有调用证据。',
        sourceActivityCallIds: [],
        result: { status: 'found', statistics: { words: 10 } },
      }),
    ).toBeUndefined()
    expect(
      agentQueryResultSchema.safeParse({
        schemaVersion: 'agent-query-result.v1',
        variant: 'metric_summary',
        title: '非法结果',
        summary: '不能携带隐藏字段。',
        sourceActivityCallIds: callIds,
        metrics: [{ key: 'words', label: '词条', value: 1 }],
        scope: '当前范围',
        thinking: 'private',
      }).success,
    ).toBe(false)
  })
})
