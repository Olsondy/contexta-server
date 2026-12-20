import type {
  AgentTurnArtifactKind,
  AgentTurnPresentation,
} from '@/modules/content/generation/agent-turn-presentation'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
  presentGenerationTaskStatus,
} from '@/modules/content/generation/operator-presentation'
import type { SchemeAgentTurnTrace } from '@/modules/content/generation/scheme-chat-contracts'
import { toolStepOutcome } from './agent-process-steps'

/**
 * The trace decision view (ADR 0053 §5): what the agent concluded and which tools it used,
 * derived only from persisted facts. Raw tool payloads are read here on the server and never
 * leave it; the view carries short operator-language summaries instead.
 */

export const traceToolLabels: Readonly<Record<string, string>> = {
  understand_request: '复述理解',
  list_wordbooks: '列出词本',
  list_tasks: '列出生成任务',
  get_content_standard: '读取内容标准',
  list_content_capabilities: '列出内容能力',
  get_scheme_context: '读取方案上下文',
  validate_scheme_draft: '校验方案',
  create_scheme_proposal: '提交方案',
  get_wordbook_summary: '查询词本',
  get_content_statistics: '查询内容统计',
  get_task_summary: '查询任务进度',
}

const intentLabels: Readonly<Record<string, string>> = {
  content_generate: '内容生成',
  wordbook_inspect: '查询词本',
  content_stats: '查询内容状态',
  task_inspect: '查询任务进度',
  capability_help: '了解可用功能',
  out_of_scope: '暂不支持的请求',
  unsafe_request: '未执行的请求',
  unclear: '需要进一步说明',
}

const artifactLabels: Readonly<Record<AgentTurnArtifactKind, string>> = {
  text: '直接回复',
  query_result: '查询结果',
  word_recommendation: '推荐词表',
  clarification: '补充需求',
  scheme: '形成内容方案',
}

const outcomeResultLabels: Readonly<Record<string, string>> = {
  clarification: '补充需求',
  proposal: '形成内容方案',
  response_only: '直接回复',
  failed: '未完成',
}

export type TraceToolStep = {
  id: string
  kind: 'tool_call' | 'tool_result'
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  /** The call key without its `:call` / `:result` suffix, shared by the pair. */
  pairKey: string
  toolName: string
  /** Redacted snapshot payload, or null when purged or truncated. */
  payload: unknown
}

export type TurnDecisionToolCall = {
  stepId: string
  tool: string
  label: string
  status: 'running' | 'completed' | 'failed' | 'interrupted'
  input: string | null
  result: string | null
}

export type TurnFactRevision = {
  factId: string
  scopeKey: string
  state: 'suggestion' | 'confirmed' | 'rejected' | 'superseded'
  value: unknown
  /** The value this revision replaced, when the fact existed before this Turn. */
  previousValue?: unknown
  /** The state of the replaced revision, when there was one. */
  previousState?: TurnFactRevision['state']
}

export type TurnProviderCall = {
  id: string
  status: string
  errorCategory?: string | null
  errorCode?: string | null
  finishReason?: string | null
  latencyMs: number | null
  responseHeadersMs?: number | null
  firstContentMs?: number | null
  inputTokens: number | null
  outputTokens: number | null
}

export type TurnFactChangeGroup = {
  key: string
  kind: 'confirmed' | 'suggestion' | 'rejected'
  scope: string | null
  items: Array<{
    factId: string
    label: string
    value: string
    previous: string | null
    reason: string | null
  }>
}

export type TurnRunMetric = {
  callId: string
  stepId: string | null
  label: string
  outcome: string
  failed: boolean
  responseHeadersMs: number | null
  firstContentMs: number | null
  latencyMs: number | null
  inputTokens: number | null
  outputTokens: number | null
}

export type TurnDecisionView = {
  conclusion: {
    headline: string
    intent: string | null
    awaiting: 'confirmation' | 'input' | null
    missingFacts: string[]
  } | null
  failure: string | null
  toolCalls: TurnDecisionToolCall[]
  /** Only what this Turn changed: edits to earlier values, suggestions and rejections. */
  factChanges: TurnFactChangeGroup[]
  /**
   * Facts this Turn set for the first time, or adopted unchanged from a suggestion. They are
   * the same values the scheme shows, so the trace counts them instead of repeating them.
   */
  factSummary: {
    confirmed: Array<TurnFactChangeGroup['items'][number] & { scope: string | null }>
    adopted: number
    formsScheme: boolean
  } | null
  rejections: Array<{ text: string; source: string }>
  /** Null when the reader may not see model service technical facts. */
  metrics: {
    calls: TurnRunMetric[]
    totalLatencyMs: number | null
    totalInputTokens: number | null
    totalOutputTokens: number | null
  } | null
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function factNames(ids: unknown): string[] {
  return Array.isArray(ids)
    ? ids.flatMap((id) => (typeof id === 'string' ? [contentOperationsFactLabel(id) ?? id] : []))
    : []
}

function listed(names: string[], limit = 5) {
  return names.length > limit
    ? `${names.slice(0, limit).join('、')} 等 ${names.length} 项`
    : names.join('、')
}

function countFacts(value: unknown): number {
  const facts = record(value)
  return facts
    ? Object.values(facts).filter((item) => item !== null && item !== undefined).length
    : 0
}

function toolInput(tool: string, payload: unknown): string | null {
  const input = record(record(payload)?.input)
  if (!input) return null
  if (tool === 'validate_scheme_draft' || tool === 'create_scheme_proposal') {
    return `${countFacts(input.facts)} 项事实`
  }
  if (typeof input.targetId === 'string') return `ID ${input.targetId.slice(0, 8)}`
  if (typeof input.query === 'string' && input.query.trim())
    return `“${input.query.trim().slice(0, 60)}”`
  return Object.keys(input).length ? null : '无参数'
}

function toolResult(tool: string, payload: unknown): string | null {
  const output = record(record(payload)?.output)
  if (!output) return null
  if (tool === 'get_scheme_context') {
    const evaluation = record(output.evaluation)
    const missing = factNames(evaluation?.missingFactIds)
    const confirmed = countFacts(output.confirmedFacts)
    return missing.length
      ? `已确认 ${confirmed} 项；还缺 ${listed(missing)}`
      : `已确认 ${confirmed} 项，需求已完整`
  }
  if (tool === 'validate_scheme_draft' || tool === 'create_scheme_proposal') {
    const missing = factNames(output.missingFactIds)
    if (output.valid === true || !missing.length) {
      return tool === 'validate_scheme_draft' ? '校验通过' : '已提交，等待形成待确认方案'
    }
    return `还缺 ${listed(missing)}`
  }
  if (tool === 'get_content_standard') {
    const standard = record(output.standard)
    return typeof standard?.schemaVersion === 'string'
      ? `内容标准 ${standard.schemaVersion}`
      : '已读取内容标准'
  }
  if (tool === 'list_content_capabilities') {
    return Array.isArray(output.capabilities) ? `共 ${output.capabilities.length} 项内容能力` : null
  }
  if (
    tool === 'get_wordbook_summary' ||
    tool === 'get_content_statistics' ||
    tool === 'get_task_summary'
  ) {
    return directAnswerFromToolResult(tool, output)
  }
  return null
}

function factValue(factId: string, value: unknown): string {
  return (
    presentContentOperationsFact(factId, value) ??
    (typeof value === 'string' ? value : JSON.stringify(value))
  )
}

function factChanges(
  revisions: readonly TurnFactRevision[],
  suggestions: NonNullable<SchemeAgentTurnTrace['outcome']['suggestions']>,
): { groups: TurnFactChangeGroup[]; firstSet: Item[]; adopted: number } {
  const groups = new Map<string, TurnFactChangeGroup>()
  const firstSet: Item[] = []
  let adopted = 0
  const add = (
    kind: TurnFactChangeGroup['kind'],
    scope: string | null,
    item: TurnFactChangeGroup['items'][number],
  ) => {
    const key = `${kind}:${scope ?? ''}`
    const group = groups.get(key) ?? { key, kind, scope, items: [] }
    if (!group.items.some((existing) => existing.factId === item.factId)) group.items.push(item)
    groups.set(key, group)
  }
  const reasons = new Map(suggestions.map((suggestion) => [suggestion.fieldId, suggestion.reason]))
  for (const revision of revisions) {
    // A revision later replaced was still what this Turn confirmed.
    const kind =
      revision.state === 'suggestion'
        ? 'suggestion'
        : revision.state === 'rejected'
          ? 'rejected'
          : 'confirmed'
    const value = factValue(revision.factId, revision.value)
    const previous =
      revision.previousValue === undefined
        ? null
        : factValue(revision.factId, revision.previousValue)
    const item = {
      factId: revision.factId,
      label: contentOperationsFactLabel(revision.factId) ?? revision.factId,
      value,
      previous,
      reason: kind === 'suggestion' ? (reasons.get(revision.factId) ?? null) : null,
    }
    if (kind === 'confirmed' && (previous === null || previous === value)) {
      if (previous !== null && revision.previousState === 'suggestion') adopted += 1
      else firstSet.push({ ...item, previous: null, scope: revision.scopeKey || null })
      continue
    }
    add(kind, kind === 'suggestion' ? null : revision.scopeKey || null, item)
  }
  for (const suggestion of suggestions) {
    add('suggestion', null, {
      factId: suggestion.fieldId,
      label: contentOperationsFactLabel(suggestion.fieldId) ?? suggestion.fieldId,
      value: factValue(suggestion.fieldId, suggestion.value),
      previous: null,
      reason: suggestion.reason,
    })
  }
  const order: Record<TurnFactChangeGroup['kind'], number> = {
    confirmed: 0,
    suggestion: 1,
    rejected: 2,
  }
  return {
    groups: [...groups.values()].sort(
      (left, right) =>
        order[left.kind] - order[right.kind] ||
        Number(left.scope !== null) - Number(right.scope !== null),
    ),
    firstSet,
    adopted,
  }
}

type Item = TurnFactChangeGroup['items'][number] & { scope: string | null }

function callOutcome(call: TurnProviderCall): { outcome: string; failed: boolean } {
  if (call.status === 'running') return { outcome: '进行中', failed: false }
  if (call.status === 'cancelled') return { outcome: '已取消', failed: true }
  if (call.status === 'failed' || call.status === 'unknown') {
    return {
      outcome: call.errorCategory === 'timeout' ? '超时' : '失败',
      failed: true,
    }
  }
  const finish: Record<string, string> = {
    'tool-calls': '调用工具',
    stop: '完成',
    length: '达到输出上限',
    'content-filter': '内容被过滤',
  }
  return { outcome: finish[call.finishReason ?? ''] ?? '完成', failed: false }
}

function sumOrNull(values: Array<number | null | undefined>): number | null {
  return values.every((value) => typeof value === 'number')
    ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
    : null
}

export function buildTurnDecisionView(input: {
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'trace_incomplete'
  outcome: SchemeAgentTurnTrace['outcome'] | null
  presentation: AgentTurnPresentation | null
  failureSummary: string | null
  toolSteps: TraceToolStep[]
  factRevisions?: TurnFactRevision[]
  repairSummaries?: string[]
  /** Omit for readers without model service access. */
  providerCalls?: Array<TurnProviderCall & { stepId: string | null }>
}): TurnDecisionView {
  const pairs = new Map<string, { call?: TraceToolStep; result?: TraceToolStep }>()
  for (const step of input.toolSteps) {
    const pair = pairs.get(step.pairKey) ?? {}
    if (step.kind === 'tool_call') pair.call = step
    else pair.result = step
    pairs.set(step.pairKey, pair)
  }
  const toolCalls = [...pairs.values()].flatMap(({ call, result }): TurnDecisionToolCall[] => {
    const anchor = result ?? call
    if (!anchor) return []
    const tool = anchor.toolName
    const registered = tool in traceToolLabels
    return [
      {
        stepId: anchor.id,
        tool,
        label: traceToolLabels[tool] ?? tool,
        status:
          result?.status ??
          (call?.status === 'completed' ? 'running' : (call?.status ?? 'running')),
        // Unregistered tools show only name and status; nothing is guessed from free text.
        input: registered && call ? toolInput(tool, call.payload) : null,
        result: registered && result ? toolResult(tool, result.payload) : null,
      },
    ]
  })
  const failed = input.status === 'failed' || input.status === 'interrupted'
  const outcome = input.outcome
  const conclusion = failed
    ? {
        headline: input.status === 'interrupted' ? '本轮已停止' : '本轮未完成',
        intent: null,
        awaiting: null,
        missingFacts: [],
      }
    : outcome
      ? {
          headline: input.presentation
            ? artifactLabels[input.presentation.artifactKind]
            : (outcomeResultLabels[outcome.result] ?? outcome.result),
          intent: intentLabels[outcome.intent] ?? outcome.intent,
          awaiting:
            input.presentation?.intervention === 'confirmation_required'
              ? ('confirmation' as const)
              : input.presentation?.intervention === 'input_required'
                ? ('input' as const)
                : null,
          missingFacts: factNames(outcome.missingFactIds),
        }
      : null
  const rejections = [
    ...(outcome?.unsupportedRequests ?? []).map((request) => {
      const factLabel = contentOperationsFactLabel(request)
      return factLabel
        ? { text: `${factLabel}的取值未通过校验，没有记录`, source: '系统校验' }
        : { text: request, source: '暂不支持的请求' }
    }),
    ...(input.repairSummaries ?? []).map((summary) => ({
      text: '模型输出未通过结构校验，已要求修复',
      source: summary,
    })),
  ]
  const calls = input.providerCalls?.map((call, index): TurnRunMetric => {
    const { outcome: callResult, failed: callFailed } = callOutcome(call)
    return {
      callId: call.id,
      stepId: call.stepId,
      label: `第 ${index + 1} 次请求`,
      outcome: callResult,
      failed: callFailed,
      responseHeadersMs: call.responseHeadersMs ?? null,
      firstContentMs: call.firstContentMs ?? null,
      latencyMs: call.latencyMs,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
    }
  })
  const facts = factChanges(input.factRevisions ?? [], outcome?.suggestions ?? [])
  return {
    conclusion,
    failure: failed ? input.failureSummary : null,
    toolCalls,
    factChanges: facts.groups,
    factSummary:
      facts.firstSet.length || facts.adopted
        ? {
            confirmed: facts.firstSet,
            adopted: facts.adopted,
            formsScheme: !failed && input.presentation?.artifactKind === 'scheme',
          }
        : null,
    rejections,
    metrics: calls?.length
      ? {
          calls,
          totalLatencyMs: sumOrNull(calls.map((call) => call.latencyMs)),
          totalInputTokens: sumOrNull(calls.map((call) => call.inputTokens)),
          totalOutputTokens: sumOrNull(calls.map((call) => call.outputTokens)),
        }
      : null,
  }
}

const stepTitles: Readonly<Record<string, string>> = {
  assistant_generation: '模型请求',
  repair: '修复模型输出',
  assistant_final: '最终回复',
  failure: '本轮未完成',
  interruption: '已停止',
}

/** Readable step titles; stored titles stay unchanged and are only used as a fallback. */
export function traceStepDisplayTitle(
  step: { kind: string; title: string; toolName?: string | null },
  generationIndex: number | null,
): string {
  if (step.kind === 'tool_call' || step.kind === 'tool_result') {
    const label = step.toolName ? (traceToolLabels[step.toolName] ?? step.toolName) : null
    if (label) return step.kind === 'tool_call' ? `调用：${label}` : `结果：${label}`
  }
  if (step.kind === 'assistant_generation' && generationIndex !== null) {
    return `第 ${generationIndex} 次模型请求`
  }
  return stepTitles[step.kind] ?? step.title
}

export function directAnswerFromToolResult(tool: string, result: Record<string, unknown>): string {
  if (tool === 'list_wordbooks' || tool === 'list_tasks') {
    const outcome = toolStepOutcome(tool, result)
    return [outcome.result ? `${outcome.result}。` : '', ...(outcome.points ?? [])]
      .filter(Boolean)
      .join('\n')
  }
  if (result.status === 'not_found') {
    return tool === 'get_wordbook_summary'
      ? '没有找到匹配的词本。请提供更准确的词本名称、编码或 ID。'
      : tool === 'get_task_summary'
        ? '没有找到匹配的生成任务。请提供任务名称、批次 ID，或者说明是否查询最近任务。'
        : '当前范围内没有可统计的内容记录。'
  }
  if (result.status === 'ambiguous') {
    const candidates = Array.isArray(result.candidates)
      ? result.candidates
          .map((candidate) => {
            if (!candidate || typeof candidate !== 'object') return null
            const value = candidate as Record<string, unknown>
            return `${String(value.name ?? value.code ?? value.id ?? '未命名')}（${String(value.code ?? value.id ?? '无标识')}）`
          })
          .filter(Boolean)
      : []
    return `匹配到多个结果：${candidates.join('、')}。请指定其中一个。`
  }
  if (tool === 'get_wordbook_summary') {
    const value = result.wordbook as Record<string, unknown> | undefined
    if (!value) return '词本查询已完成，但没有可展示的摘要。'
    const status = value.contentStatus as Record<string, unknown> | undefined
    return [
      `词本“${String(value.name ?? value.code ?? '未命名')}”当前有 ${String(value.memberCount ?? 0)} 个有效成员。`,
      value.description ? `说明：${String(value.description)}。` : '',
      status
        ? `内容状态：未生成 ${String(status.notStarted ?? 0)}、草稿 ${String(status.draft ?? 0)}、待审核 ${String(status.inReview ?? 0)}、已审核 ${String(status.approved ?? 0)}。`
        : '',
      value.archived ? '该词本已归档。' : '',
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (tool === 'get_content_statistics') {
    const value = result.statistics as Record<string, unknown> | undefined
    if (!value) return '内容统计已完成，但没有可展示的数据。'
    return `当前共有 ${String(value.words ?? 0)} 个未归档基础词条；内容记录中，草稿 ${String(value.draft ?? 0)}、待审核 ${String(value.inReview ?? 0)}、已审核 ${String(value.approved ?? 0)}。`
  }
  const value = result.task as Record<string, unknown> | undefined
  if (!value) return '任务查询已完成，但没有可展示的摘要。'
  return `任务“${String(value.name ?? '未命名')}”当前${presentGenerationTaskStatus(value.status)}；共 ${String(value.total ?? 0)} 项，等待处理 ${String(value.queued ?? 0)} 项、生成中 ${String(value.running ?? 0)} 项、已完成 ${String(value.succeeded ?? 0)} 项、未完成 ${String(value.failed ?? 0)} 项。`
}
