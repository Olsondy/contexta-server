import { z } from 'zod'

const queryResultSourceSchema = z.array(z.string().trim().min(1).max(160)).min(1).max(20)
const queryResultValueSchema = z.union([z.string().trim().min(1).max(500), z.number().finite()])

const queryResultFactSchema = z.strictObject({
  key: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(80),
  value: queryResultValueSchema,
  description: z.string().trim().min(1).max(500).optional(),
})

const queryResultBaseShape = {
  schemaVersion: z.literal('agent-query-result.v1'),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(2_000),
  sourceActivityCallIds: queryResultSourceSchema,
}

export const agentQueryResultSchema = z.discriminatedUnion('variant', [
  z.strictObject({
    ...queryResultBaseShape,
    variant: z.literal('entity_summary'),
    entity: z.strictObject({
      type: z.literal('wordbook'),
      id: z.uuid(),
      name: z.string().trim().min(1).max(160),
      code: z.string().trim().min(1).max(120),
      description: z.string().trim().min(1).max(1_000).nullable(),
      archived: z.boolean(),
      facts: z.array(queryResultFactSchema).min(1).max(12),
    }),
  }),
  z.strictObject({
    ...queryResultBaseShape,
    variant: z.literal('metric_summary'),
    scope: z.string().trim().min(1).max(500),
    metrics: z.array(queryResultFactSchema).min(1).max(12),
  }),
  z.strictObject({
    ...queryResultBaseShape,
    variant: z.literal('status_summary'),
    status: z.strictObject({
      value: z.string().trim().min(1).max(80),
      label: z.string().trim().min(1).max(80),
      tone: z.enum(['neutral', 'success', 'warning', 'danger']),
    }),
    metrics: z.array(queryResultFactSchema).min(1).max(12),
    details: z.array(queryResultFactSchema).max(8),
  }),
])

export type AgentQueryResult = z.infer<typeof agentQueryResultSchema>

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function taskStatusPresentation(value: unknown) {
  const status = text(value) ?? 'unknown'
  const presentations: Record<
    string,
    { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }
  > = {
    pending: { label: '等待执行', tone: 'neutral' },
    running: { label: '执行中', tone: 'warning' },
    succeeded: { label: '已完成', tone: 'success' },
    partially_succeeded: { label: '部分完成', tone: 'warning' },
    failed: { label: '执行失败', tone: 'danger' },
    cancelled: { label: '已取消', tone: 'neutral' },
  }
  return { value: status, ...(presentations[status] ?? { label: status, tone: 'neutral' }) }
}

export function buildAgentQueryResult(input: {
  tool: 'get_wordbook_summary' | 'get_content_statistics' | 'get_task_summary'
  result: Record<string, unknown>
  summary: string
  sourceActivityCallIds: string[]
}): AgentQueryResult | undefined {
  if (input.result.status !== 'found' || input.sourceActivityCallIds.length === 0) return undefined

  if (input.tool === 'get_wordbook_summary') {
    const wordbook = record(input.result.wordbook)
    const id = text(wordbook?.id)
    const name = text(wordbook?.name)
    const code = text(wordbook?.code)
    if (!id || !name || !code) return undefined
    const contentStatus = record(wordbook?.contentStatus)
    return agentQueryResultSchema.parse({
      schemaVersion: 'agent-query-result.v1',
      variant: 'entity_summary',
      title: name,
      summary: input.summary,
      sourceActivityCallIds: input.sourceActivityCallIds,
      entity: {
        type: 'wordbook',
        id,
        name,
        code,
        description: text(wordbook?.description) ?? null,
        archived: wordbook?.archived === true,
        facts: [
          { key: 'code', label: '词本编码', value: code },
          { key: 'memberCount', label: '有效成员', value: count(wordbook?.memberCount) },
          {
            key: 'availability',
            label: '可用状态',
            value: wordbook?.archived === true ? '已归档' : '可用',
          },
          ...(contentStatus
            ? [
                { key: 'draft', label: '内容草稿', value: count(contentStatus.draft) },
                { key: 'inReview', label: '待审核', value: count(contentStatus.inReview) },
                { key: 'approved', label: '已审核', value: count(contentStatus.approved) },
              ]
            : []),
        ],
      },
    })
  }

  if (input.tool === 'get_content_statistics') {
    const statistics = record(input.result.statistics)
    if (!statistics) return undefined
    const definitions = record(input.result.definitions)
    const metrics = [
      ['words', '基础词条'],
      ['draft', '内容草稿'],
      ['inReview', '待审核'],
      ['approved', '已审核'],
    ] as const
    return agentQueryResultSchema.parse({
      schemaVersion: 'agent-query-result.v1',
      variant: 'metric_summary',
      title: '当前内容准备状态',
      summary: input.summary,
      sourceActivityCallIds: input.sourceActivityCallIds,
      scope: text(input.result.scope) ?? '当前授权范围',
      metrics: metrics.map(([key, label]) => ({
        key,
        label,
        value: count(statistics[key]),
        ...(text(definitions?.[key]) ? { description: text(definitions?.[key]) } : {}),
      })),
    })
  }

  const task = record(input.result.task)
  const id = text(task?.id)
  const name = text(task?.name)
  if (!task || !id || !name) return undefined
  return agentQueryResultSchema.parse({
    schemaVersion: 'agent-query-result.v1',
    variant: 'status_summary',
    title: name,
    summary: input.summary,
    sourceActivityCallIds: input.sourceActivityCallIds,
    status: taskStatusPresentation(task.status),
    metrics: [
      { key: 'total', label: '全部', value: count(task.total) },
      { key: 'queued', label: '等待处理', value: count(task.queued) },
      { key: 'running', label: '生成中', value: count(task.running) },
      { key: 'succeeded', label: '已完成', value: count(task.succeeded) },
      { key: 'failed', label: '未完成', value: count(task.failed) },
    ],
    details: [
      { key: 'id', label: '批次 ID', value: id },
      ...(text(task.model)
        ? [{ key: 'model', label: '内容模型', value: text(task.model) as string }]
        : []),
    ],
  })
}
