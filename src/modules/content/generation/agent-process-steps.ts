import type { AgentActivityKey } from './agent-activity-contracts'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
  presentGenerationTaskStatus,
} from './operator-presentation'

/**
 * A Turn's public process, one step per thing the assistant did: what it understood, what it
 * looked up and found, which requirements it recorded and what it needs next. Step text is built
 * here from tool results and service decisions; the model never writes a step directly.
 */
export const agentStepTitles: Readonly<Record<AgentActivityKey, string>> = {
  understand_request: '理解要求',
  get_content_standard: '核对内容要求',
  list_content_capabilities: '确认可处理的内容类型',
  get_scheme_context: '读取已确认的信息',
  validate_scheme_draft: '检查方案是否完整',
  create_scheme_proposal: '整理待确认方案',
  list_wordbooks: '查询词本',
  get_wordbook_summary: '查询词本',
  get_content_statistics: '统计内容状态',
  list_tasks: '查询任务',
  get_task_summary: '查询任务进度',
  record_requirements: '记录要求',
  next_step: '下一步',
}

export type AgentStepOutcome = { result?: string; points?: string[] }

const POINT_MAX_LENGTH = 300
const LISTED_POINTS = 8

export function stepPoint(text: string): string {
  const characters = Array.from(text.replace(/\s+/gu, ' ').trim())
  return characters.length > POINT_MAX_LENGTH
    ? `${characters.slice(0, POINT_MAX_LENGTH - 1).join('')}…`
    : characters.join('')
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const entry = record(item)
    return entry ? [entry] : []
  })
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function listedPoints(items: string[], total: number, unit: string): string[] {
  const shown = items.slice(0, LISTED_POINTS).map(stepPoint)
  return total > shown.length ? [...shown, `另有 ${total - shown.length} ${unit}`] : shown
}

function wordbookLine(wordbook: Record<string, unknown>): string {
  const version = typeof wordbook.publishedVersion === 'number' ? wordbook.publishedVersion : null
  return [
    text(wordbook.name) ?? text(wordbook.code) ?? '未命名词本',
    text(wordbook.category),
    `${count(wordbook.memberCount)} 词`,
    version === null ? '未发布' : `线上 v${version}`,
    wordbook.archived === true ? '已归档' : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

function contentStatusLine(status: Record<string, unknown>): string {
  return `已审核 ${count(status.approved)} · 待审核 ${count(status.inReview)} · 草稿 ${count(status.draft)} · 未生成 ${count(status.notStarted)}`
}

function taskLine(task: Record<string, unknown>): string {
  const failed = count(task.failed)
  return [
    text(task.name) ?? '生成任务',
    presentGenerationTaskStatus(task.status),
    `完成 ${count(task.succeeded)}/${count(task.total)}`,
    failed ? `未完成 ${failed}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

function filterText(filters: Record<string, unknown> | undefined): string {
  if (!filters) return ''
  const parts = [
    text(filters.query) ? `名称含“${text(filters.query)}”` : undefined,
    text(filters.purpose) ? `用途“${text(filters.purpose)}”` : undefined,
    filters.access === 'free' ? '免费' : filters.access === 'paid' ? '付费' : undefined,
    filters.published === true ? '已发布' : filters.published === false ? '未发布' : undefined,
    filters.archived === 'archived'
      ? '已归档'
      : filters.archived === 'all'
        ? '含已归档'
        : undefined,
  ].filter(Boolean)
  return parts.length ? `（${parts.join('，')}）` : ''
}

const taskFilterLabels: Readonly<Record<string, string>> = {
  attention: '需要处理的',
  pending: '等待中的',
  running: '进行中的',
  succeeded: '已完成的',
}

export function toolStepOutcome(
  name: AgentActivityKey,
  result: Record<string, unknown>,
): AgentStepOutcome {
  switch (name) {
    case 'understand_request': {
      const points = Array.isArray(result.points)
        ? result.points.flatMap((point) => (text(point) ? [stepPoint(text(point) as string)] : []))
        : []
      return {
        ...(text(result.summary) ? { result: stepPoint(text(result.summary) as string) } : {}),
        ...(points.length ? { points } : {}),
      }
    }
    case 'get_content_standard': {
      const standard = record(result.standard)
      if (!standard) return { result: '暂时无法读取这类内容的具体要求。' }
      return {
        result: `${text(standard.titleZh) ?? '内容要求'}：${text(standard.descriptionZh) ?? '已核对当前要求。'}`,
      }
    }
    case 'list_content_capabilities': {
      const titles = records(result.capabilities).flatMap((item) => text(item.titleZh) ?? [])
      return { result: `当前可以处理：${titles.join('、') || '暂无可用内容类型'}` }
    }
    case 'get_scheme_context': {
      const confirmed = Object.keys(record(result.confirmedFacts) ?? {})
      return {
        result: confirmed.length
          ? `已确认：${confirmed.map((factId) => contentOperationsFactLabel(factId) ?? factId).join('、')}`
          : '还没有已确认的要求，从本次消息开始整理。',
      }
    }
    case 'validate_scheme_draft': {
      if (result.valid === true) return { result: '内容要求已经完整。' }
      const missing = Array.isArray(result.missingFactIds)
        ? result.missingFactIds.flatMap((factId) =>
            typeof factId === 'string' ? (contentOperationsFactLabel(factId) ?? []) : [],
          )
        : []
      return { result: missing.length ? `还需要补充：${missing.join('、')}` : '要求尚不完整。' }
    }
    case 'create_scheme_proposal':
      return { result: '方案由系统在要求齐全后整理。' }
    case 'list_wordbooks': {
      const wordbooks = records(result.wordbooks)
      const total = count(result.total)
      return {
        result: `共 ${total} 本${filterText(record(result.filters))}，已发布 ${count(result.published)} 本`,
        ...(wordbooks.length
          ? { points: listedPoints(wordbooks.map(wordbookLine), total, '本') }
          : {}),
      }
    }
    case 'get_wordbook_summary': {
      if (result.status === 'not_found') return { result: '没有找到匹配的词本。' }
      if (result.status === 'ambiguous') {
        const candidates = records(result.candidates)
        const total = count(result.total) || candidates.length
        return {
          result: `匹配到 ${total} 本，需要指明其中一本`,
          points: listedPoints(
            candidates.map((item) => text(item.name) ?? text(item.code) ?? '未命名词本'),
            total,
            '本',
          ),
        }
      }
      const wordbook = record(result.wordbook)
      if (!wordbook) return { result: '已查询词本。' }
      const status = record(wordbook.contentStatus)
      const theme = record(wordbook.theme)
      return {
        result: wordbookLine(wordbook),
        points: [
          ...(status ? [contentStatusLine(status)] : []),
          [text(wordbook.category), text(theme?.name)].filter(Boolean).join(' · '),
        ]
          .filter(Boolean)
          .map(stepPoint),
      }
    }
    case 'get_content_statistics': {
      const stats = record(result.statistics)
      return {
        result: stats
          ? `词条 ${count(stats.words)} · 草稿 ${count(stats.draft)} · 待审核 ${count(stats.inReview)} · 已审核 ${count(stats.approved)}`
          : '已统计内容状态。',
      }
    }
    case 'list_tasks': {
      const tasks = records(result.tasks)
      const total = count(result.total)
      const filters = record(result.filters)
      const label = taskFilterLabels[text(filters?.status) ?? ''] ?? ''
      return {
        result: `共 ${total} 个${label}生成批次`,
        ...(tasks.length ? { points: listedPoints(tasks.map(taskLine), total, '个') } : {}),
      }
    }
    case 'get_task_summary': {
      if (result.status === 'not_found') return { result: '没有找到匹配的生成任务。' }
      if (result.status === 'ambiguous') {
        const candidates = records(result.candidates)
        return {
          result: `匹配到 ${candidates.length} 个任务，需要指明其中一个`,
          points: candidates.map((item) => stepPoint(text(item.name) ?? '生成任务')),
        }
      }
      const task = record(result.task)
      return { result: task ? taskLine(task) : '已查询任务状态。' }
    }
    case 'record_requirements':
    case 'next_step':
      return {}
  }
}

/** One line of the 记录要求 step: what was confirmed or suggested, for which purpose. */
export function requirementPoint(input: {
  kind: 'confirmed' | 'suggested'
  factId: string
  label?: string
  purpose?: string
  value: unknown
  reason?: string
}): string {
  const label = input.label ?? contentOperationsFactLabel(input.factId) ?? input.factId
  const value = presentContentOperationsFact(input.factId, input.value) ?? '已填写'
  const scope = input.purpose && input.purpose !== '*' ? `${input.purpose} · ` : ''
  const reason = input.kind === 'suggested' && input.reason ? `（${input.reason}）` : ''
  return stepPoint(
    `${input.kind === 'confirmed' ? '确认' : '建议'} · ${scope}${label}：${value}${reason}`,
  )
}
