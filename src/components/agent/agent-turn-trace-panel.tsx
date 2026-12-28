'use client'

import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleStop,
  ExternalLink,
  ListTree,
  Loader2,
  MessageSquare,
  Wrench,
  X,
} from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import {
  getTraceStepDetailAction,
  type TraceStepDetailActionState,
} from '@/app/dashboard/(protected)/content-plans/actions'
import { CopyableId } from '@/components/agent/copyable-id'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatExactDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { ConversationTraceStepDto } from '@/modules/content/generation/conversation-trace'
import {
  contentOperationsFactLabel,
  presentContentOperationsFact,
} from '@/modules/content/generation/operator-presentation'
import type { SchemeAgentTurnDto } from '@/modules/content/generation/workbench-service'

const intentLabels = {
  content_generate: '规划内容生产',
  wordbook_inspect: '查询词本',
  content_stats: '查询内容状态',
  task_inspect: '查询任务进度',
  capability_help: '了解可用功能',
  out_of_scope: '暂不支持',
  unsafe_request: '请求未执行',
  unclear: '等待说明',
} as const

const stepKindLabels: Record<ConversationTraceStepDto['kind'], string> = {
  assistant_generation: '模型响应',
  tool_call: '调用工具',
  tool_result: '工具结果',
  repair: '模型修复',
  assistant_final: '最终回复',
  failure: '执行失败',
  interruption: '执行中断',
}

const activityLabels: Record<string, string> = {
  get_content_standard: '核对内容要求',
  list_content_capabilities: '确认可处理的内容类型',
  get_scheme_context: '读取已确认的信息',
  validate_scheme_draft: '检查方案是否完整',
  create_scheme_proposal: '整理待确认方案',
  get_wordbook_summary: '查询词本',
  get_content_statistics: '统计内容状态',
  get_task_summary: '查询任务进度',
}

function turnStatus(turn: SchemeAgentTurnDto) {
  if (turn.status === 'running') return { label: '处理中', tone: 'accent' as const }
  if (turn.status === 'interrupted') return { label: '已停止', tone: 'neutral' as const }
  if (turn.status === 'failed') return { label: '未完成', tone: 'destructive' as const }
  if (turn.completeness === 'purged') return { label: '详情已清理', tone: 'neutral' as const }
  if (turn.status === 'trace_incomplete' || turn.completeness === 'truncated') {
    return { label: '轨迹不完整', tone: 'warning' as const }
  }
  if (turn.completeness === 'legacy_incomplete') {
    return { label: '历史记录', tone: 'neutral' as const }
  }
  return { label: '已完成', tone: 'success' as const }
}

function stepStatusIcon(step: ConversationTraceStepDto) {
  if (step.status === 'running')
    return <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
  if (step.status === 'failed') return <AlertTriangle className="size-4 text-destructive" />
  if (step.status === 'interrupted') return <CircleStop className="size-4 text-destructive" />
  if (step.kind === 'tool_call' || step.kind === 'tool_result') return <Wrench className="size-4" />
  return <CheckCircle2 className="size-4 text-success" />
}

function keyedSnapshotItems(values: unknown[]) {
  const occurrences = new Map<string, number>()
  return values.map((value) => {
    const serialized = JSON.stringify(value) ?? String(value)
    let hash = 2166136261
    for (let index = 0; index < serialized.length; index += 1) {
      hash ^= serialized.charCodeAt(index)
      hash = Math.imul(hash, 16777619)
    }
    const base = `${typeof value}:${hash >>> 0}`
    const occurrence = (occurrences.get(base) ?? 0) + 1
    occurrences.set(base, occurrence)
    return { key: `${base}:${occurrence}`, value }
  })
}

function ReadableSnapshot({ value }: { value: unknown }): ReactNode {
  if (value === null || value === undefined) {
    return <p className="text-sm text-muted-foreground">该 Step 没有这一侧的内容。</p>
  }
  if (Array.isArray(value)) {
    return (
      <ol className="grid gap-2">
        {keyedSnapshotItems(value).map((item) => (
          <li key={item.key} className="rounded-md border bg-background p-3">
            <ReadableSnapshot value={item.value} />
          </li>
        ))}
      </ol>
    )
  }
  if (typeof value === 'object') {
    return (
      <dl className="grid gap-3">
        {Object.entries(value).map(([key, item]) => (
          <div key={key} className="min-w-0 border-b pb-3 last:border-b-0 last:pb-0">
            <dt className="font-mono text-xs text-muted-foreground">{key}</dt>
            <dd className="mt-1 min-w-0 wrap-break-word text-sm leading-6">
              <ReadableSnapshot value={item} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }
  if (typeof value === 'string') return <span className="whitespace-pre-wrap">{value}</span>
  return <span>{String(value)}</span>
}

function SnapshotViewer({ value }: { value: unknown }) {
  const [view, setView] = useState<'readable' | 'json'>('readable')
  if (value === null || value === undefined) {
    return <p className="text-sm text-muted-foreground">该 Step 没有这一侧的内容。</p>
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">Adapter 边界的模型可见语义，已在写库前脱敏</p>
        <fieldset className="flex shrink-0 rounded-md border p-0.5">
          <legend className="sr-only">快照展示方式</legend>
          <button
            type="button"
            className={cn(
              'min-h-9 rounded px-2 text-xs outline-none hover:bg-accent-muted hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
              view === 'readable' && 'bg-accent-muted font-medium text-accent-muted-foreground',
            )}
            aria-pressed={view === 'readable'}
            onClick={() => setView('readable')}
          >
            结构化
          </button>
          <button
            type="button"
            className={cn(
              'min-h-9 rounded px-2 text-xs outline-none hover:bg-accent-muted hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
              view === 'json' && 'bg-accent-muted font-medium text-accent-muted-foreground',
            )}
            aria-pressed={view === 'json'}
            onClick={() => setView('json')}
          >
            JSON
          </button>
        </fieldset>
      </div>
      {view === 'readable' ? (
        <div className="rounded-lg border bg-muted/15 p-3">
          <ReadableSnapshot value={value} />
        </div>
      ) : (
        <pre className="overflow-x-auto whitespace-pre-wrap wrap-break-word rounded-lg border bg-muted/35 p-3 font-mono text-xs leading-5">
          {JSON.stringify(value, null, 2)}
        </pre>
      )}
    </div>
  )
}

function LegacyTurn({
  turn,
  canViewModelCalls,
}: {
  turn: SchemeAgentTurnDto
  canViewModelCalls: boolean
}) {
  const outcome = turn.trace?.outcome
  const facts = Object.entries(outcome?.facts ?? turn.knownFacts).flatMap(([factId, value]) => {
    const label = contentOperationsFactLabel(factId)
    const presentedValue = presentContentOperationsFact(factId, value)
    return label && presentedValue ? [{ factId, label, value: presentedValue }] : []
  })
  const activities = turn.activities.filter(
    (activity) => activity.status === 'completed' || activity.status === 'failed',
  )
  return (
    <div className="grid gap-4">
      <div className="flex gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-medium">历史轨迹不完整</p>
          <p className="mt-1 text-muted-foreground">
            该轮产生于逐步轨迹启用之前，只展示当时确实保存的对话、业务结果和工具摘要。
          </p>
        </div>
      </div>
      {outcome ? (
        <section>
          <h3 className="text-sm font-semibold">处理结果 · {intentLabels[outcome.intent]}</h3>
          {facts.length ? (
            <dl className="mt-2 grid gap-2 border-t pt-3 text-sm sm:grid-cols-2">
              {facts.map((fact) => (
                <div key={fact.factId}>
                  <dt className="text-muted-foreground">{fact.label}</dt>
                  <dd className="mt-0.5 wrap-break-word">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </section>
      ) : null}
      {activities.length ? (
        <section>
          <h3 className="text-sm font-semibold">已保存的工具摘要</h3>
          <ol className="mt-2 divide-y border-y text-sm">
            {activities.map((activity) => (
              <li
                key={`${activity.callId ?? activity.tool}:${activity.sequence ?? activity.offsetMs ?? 0}`}
                className="flex min-h-11 items-center justify-between gap-3 py-2"
              >
                <span>{activityLabels[activity.tool] ?? activity.summary}</span>
                <span className="text-muted-foreground">
                  {activity.status === 'failed' ? '未完成' : '已完成'}
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {turn.assistantText ? (
        <section>
          <h3 className="text-sm font-semibold">最终回复</h3>
          <p className="mt-2 whitespace-pre-wrap border-t pt-3 text-sm leading-6">
            {turn.assistantText}
          </p>
        </section>
      ) : null}
      {canViewModelCalls && turn.providerTurnId && turn.providerCalls?.length ? (
        <Link
          className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'w-fit')}
          href={`/dashboard/settings/generation?section=calls&turnId=${encodeURIComponent(turn.providerTurnId)}`}
        >
          查看本轮调用技术信息
          <ExternalLink data-icon="inline-end" />
        </Link>
      ) : null}
    </div>
  )
}

type PersistentStep = NonNullable<SchemeAgentTurnDto['steps']>[number]

function toolStatusIcon(status: string) {
  if (status === 'running')
    return <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
  if (status === 'failed' || status === 'interrupted')
    return <AlertTriangle className="size-4 text-destructive" />
  return <CheckCircle2 className="size-4 text-success" />
}

function formatSeconds(milliseconds: number | null) {
  return milliseconds === null ? '—' : `${(milliseconds / 1000).toFixed(1)} s`
}

function formatTokens(input: number | null, output: number | null) {
  return input === null || output === null
    ? '—'
    : `${input.toLocaleString('zh-CN')} / ${output.toLocaleString('zh-CN')}`
}

/** First-time and adopted Facts are the scheme's own values, so they are counted, not repeated. */
function FactSummary({
  summary,
  onShowScheme,
}: {
  summary: NonNullable<NonNullable<SchemeAgentTurnDto['decision']>['factSummary']>
  onShowScheme?: () => void
}) {
  const parts = [
    ...(summary.confirmed.length ? [`本轮确认 ${summary.confirmed.length} 项`] : []),
    ...(summary.adopted ? [`采纳建议 ${summary.adopted} 项`] : []),
  ]
  return (
    <Collapsible className="grid">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span>{parts.join('，')}</span>
        {onShowScheme ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0"
            onClick={onShowScheme}
          >
            <MessageSquare data-icon="inline-start" />
            查看方案
          </Button>
        ) : summary.confirmed.length ? (
          <CollapsibleTrigger
            render={<Button type="button" variant="link" size="sm" className="h-auto px-0" />}
            className="group/facts"
          >
            查看明细
            <ChevronRight
              aria-hidden="true"
              data-icon="inline-end"
              className="transition-transform group-data-panel-open/facts:rotate-90 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        ) : null}
      </div>
      {onShowScheme ? null : (
        <CollapsibleContent className="pt-2">
          <dl className="grid gap-x-4 gap-y-2 border-y py-2 text-sm sm:grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)]">
            {summary.confirmed.map((item) => (
              <div key={`${item.scope ?? ''}:${item.factId}`} className="contents">
                <dt className="text-muted-foreground">
                  {item.label}
                  {item.scope ? ` · ${item.scope}` : ''}
                </dt>
                <dd className="wrap-anywhere">{item.value}</dd>
              </div>
            ))}
          </dl>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

/** The decision view of one persistent Turn (ADR 0053 §5): conclusion first, then tools. */
function TurnDecision({
  turn,
  selectedStepId,
  stepButtonRefs,
  onOpenStep,
  onShowReply,
}: {
  turn: SchemeAgentTurnDto
  selectedStepId: string | null
  stepButtonRefs: { current: Map<string, HTMLButtonElement> }
  onOpenStep(stepId: string): void
  onShowReply?: (userMessageId: string) => void
}) {
  const decision = turn.decision
  const conclusion = decision?.conclusion
  const steps = (turn.steps ?? []).filter((step) => step.kind !== 'assistant_final')
  const register = (stepId: string) => (node: HTMLButtonElement | null) => {
    if (node) stepButtonRefs.current.set(stepId, node)
    else stepButtonRefs.current.delete(stepId)
  }
  return (
    <>
      {conclusion ? (
        <section aria-label="本轮结论" className="grid gap-2 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2 text-base font-semibold">
            {conclusion.headline}
            {conclusion.awaiting ? (
              <Badge variant="status">
                <BadgeDot tone="warning" />
                <BadgeLabel>
                  {conclusion.awaiting === 'confirmation' ? '等待确认' : '需要补充信息'}
                </BadgeLabel>
              </Badge>
            ) : null}
            {decision?.failure !== null && decision?.failure !== undefined ? (
              <Badge variant="status">
                <BadgeDot tone={turn.status === 'interrupted' ? 'neutral' : 'destructive'} />
                <BadgeLabel>{turn.status === 'interrupted' ? '已停止' : '未完成'}</BadgeLabel>
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {conclusion.intent ? (
              <span>
                识别为 <span className="font-medium text-foreground">{conclusion.intent}</span>
              </span>
            ) : null}
            {conclusion.missingFacts.length ? (
              <span>
                还缺{' '}
                <span className="font-medium text-foreground">
                  {conclusion.missingFacts.join('、')}
                </span>
              </span>
            ) : null}
            {decision?.failure ? <span>{decision.failure}</span> : null}
            {turn.assistantMessageId && turn.userMessageId && onShowReply ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0"
                onClick={() => onShowReply(turn.userMessageId ?? '')}
              >
                <MessageSquare data-icon="inline-start" />
                在对话中查看回复
              </Button>
            ) : null}
          </div>
        </section>
      ) : (
        <p className="rounded-lg bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
          这一轮没有保存结论，只能查看处理步骤。
        </p>
      )}
      {decision?.factChanges.length || decision?.factSummary ? (
        <section className="grid gap-3">
          <h3 className="flex items-baseline gap-2 text-sm font-semibold">
            事实变化
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {decision.factChanges.reduce((total, group) => total + group.items.length, 0) +
                (decision.factSummary?.confirmed.length ?? 0) +
                (decision.factSummary?.adopted ?? 0)}{' '}
              项
            </span>
          </h3>
          {decision.factSummary ? (
            <FactSummary
              summary={decision.factSummary}
              onShowScheme={
                decision.factSummary.formsScheme &&
                turn.assistantMessageId &&
                turn.userMessageId &&
                onShowReply
                  ? () => onShowReply(turn.userMessageId ?? '')
                  : undefined
              }
            />
          ) : null}
          {decision.factChanges.map((group) => (
            <div key={group.key} className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">
                {group.kind === 'suggestion'
                  ? '建议 · 待你确认'
                  : group.kind === 'rejected'
                    ? '已拒绝'
                    : `已确认 · ${group.scope ?? '方案共用'}`}
              </p>
              <ul className="divide-y border-y">
                {group.items.map((item) => (
                  <li
                    key={item.factId}
                    className="grid gap-x-4 gap-y-1 py-2 text-sm sm:grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)_auto] sm:items-baseline"
                  >
                    <span className="text-muted-foreground">{item.label}</span>
                    <span className="wrap-anywhere">
                      {item.previous !== null ? (
                        <>
                          <span className="text-muted-foreground line-through">
                            {item.previous}
                          </span>
                          <span aria-hidden="true" className="mx-1.5 text-muted-foreground">
                            →
                          </span>
                          <span className="sr-only">改为</span>
                        </>
                      ) : null}
                      {item.value}
                    </span>
                    <Badge variant="status" className="w-fit">
                      <BadgeDot
                        tone={
                          group.kind === 'suggestion'
                            ? 'warning'
                            : group.kind === 'rejected'
                              ? 'neutral'
                              : 'success'
                        }
                      />
                      <BadgeLabel>
                        {group.kind === 'suggestion'
                          ? '建议'
                          : group.kind === 'rejected'
                            ? '已拒绝'
                            : item.previous !== null
                              ? '已修改'
                              : '已确认'}
                      </BadgeLabel>
                    </Badge>
                    {item.reason ? (
                      <span className="text-sm text-muted-foreground sm:col-start-2 sm:col-end-4">
                        {item.reason}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}
      {decision?.rejections.length ? (
        <section className="grid gap-2">
          <h3 className="flex items-baseline gap-2 text-sm font-semibold">
            系统拦截
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {decision.rejections.length} 项
            </span>
          </h3>
          <ul className="grid gap-2">
            {decision.rejections.map((rejection, index) => (
              <li
                // Rejections have no identity of their own; their order is the record order.
                // biome-ignore lint/suspicious/noArrayIndexKey: stable persisted order
                key={index}
                className="flex items-start gap-2 rounded-lg bg-accent-muted px-3 py-2.5 text-sm text-accent-muted-foreground dark:bg-muted dark:text-foreground"
              >
                <span
                  aria-hidden="true"
                  className="mt-2 size-1.5 shrink-0 rounded-full bg-warning"
                />
                <span>
                  {rejection.text}
                  <span className="mt-0.5 block text-accent-muted-foreground/80 dark:text-muted-foreground">
                    {rejection.source}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {decision?.toolCalls.length ? (
        <section className="grid gap-2">
          <h3 className="flex items-baseline gap-2 text-sm font-semibold">
            工具调用
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {decision.toolCalls.length} 次
            </span>
          </h3>
          <div className="relative isolate">
            <SlidingHighlight className="rounded-none" />
            <ol className="divide-y border-y">
              {decision.toolCalls.map((call) => (
                <li key={call.stepId}>
                  <button
                    ref={register(call.stepId)}
                    data-highlight-item=""
                    type="button"
                    aria-current={selectedStepId === call.stepId ? 'true' : undefined}
                    aria-label={`查看工具调用详情：${call.label}`}
                    className={cn(
                      'grid min-h-11 w-full grid-cols-[1rem_minmax(0,1fr)_1rem] items-start gap-x-2.5 gap-y-0.5 px-1 py-2.5 text-left outline-none transition-colors hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground hover:[&_.text-muted-foreground]:text-inherit active:[&_.text-muted-foreground]:text-inherit aria-[current=true]:[&_.text-muted-foreground]:text-inherit focus-visible:ring-3 focus-visible:ring-ring/50',
                      selectedStepId === call.stepId &&
                        'bg-accent-muted text-accent-muted-foreground',
                    )}
                    onClick={() => onOpenStep(call.stepId)}
                  >
                    <span className="mt-0.5">{toolStatusIcon(call.status)}</span>
                    <span className="font-medium">{call.label}</span>
                    <ChevronRight className="mt-0.5 size-4 text-muted-foreground" />
                    {call.input ? (
                      <span className="col-start-2 text-sm text-muted-foreground">
                        输入：{call.input}
                      </span>
                    ) : null}
                    {call.result ? (
                      <span className="col-start-2 text-sm text-muted-foreground">
                        结果：{call.result}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}
      {decision?.metrics ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">运行指标</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">模型请求</th>
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">结束</th>
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">收到响应头</th>
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">首个内容</th>
                  <th className="py-1.5 pr-3 font-medium whitespace-nowrap">耗时</th>
                  <th className="py-1.5 font-medium whitespace-nowrap">输入 / 输出 Token</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {decision.metrics.calls.map((call) => (
                  <tr key={call.callId} className="border-b">
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {call.stepId ? (
                        <Button
                          ref={register(call.stepId)}
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`查看${call.label}的详情`}
                          onClick={() => call.stepId && onOpenStep(call.stepId)}
                        >
                          {call.label}
                        </Button>
                      ) : (
                        call.label
                      )}
                    </td>
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {call.failed ? (
                        <Badge variant="status">
                          <BadgeDot tone="destructive" />
                          <BadgeLabel>{call.outcome}</BadgeLabel>
                        </Badge>
                      ) : (
                        call.outcome
                      )}
                    </td>
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {formatSeconds(call.responseHeadersMs)}
                    </td>
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {formatSeconds(call.firstContentMs)}
                    </td>
                    <td className="py-1 pr-3 whitespace-nowrap">{formatSeconds(call.latencyMs)}</td>
                    <td className="py-1 whitespace-nowrap">
                      {formatTokens(call.inputTokens, call.outputTokens)}
                    </td>
                  </tr>
                ))}
              </tbody>
              {decision.metrics.calls.length > 1 ? (
                <tfoot className="font-medium tabular-nums">
                  <tr>
                    <td className="py-1.5 pr-3">合计</td>
                    <td colSpan={3} />
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      {formatSeconds(decision.metrics.totalLatencyMs)}
                    </td>
                    <td className="py-1.5 whitespace-nowrap">
                      {formatTokens(
                        decision.metrics.totalInputTokens,
                        decision.metrics.totalOutputTokens,
                      )}
                    </td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
          {decision.metrics.calls.some(
            (call) =>
              call.failed && call.responseHeadersMs === null && call.firstContentMs === null,
          ) ? (
            <p className="text-sm text-muted-foreground">
              两项时间都为空：调用没有收到任何响应，或发生在开始记录这两项时间之前。
            </p>
          ) : null}
        </section>
      ) : null}
      {steps.length ? (
        <details className="group/steps">
          <summary className="group/steps-trigger inline-flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg px-1 text-sm font-semibold outline-none transition-colors hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open/steps:rotate-90 motion-reduce:transition-none" />
            全部步骤
            <span className="text-xs font-medium text-muted-foreground tabular-nums group-hover/steps-trigger:text-accent-muted-foreground/80">
              {steps.length}
            </span>
          </summary>
          <div className="relative isolate mt-2">
            <SlidingHighlight className="rounded-lg" />
            <ol>
              {steps.map((step: PersistentStep) => (
                <li key={step.id}>
                  <button
                    ref={register(step.id)}
                    data-highlight-item=""
                    type="button"
                    aria-current={selectedStepId === step.id ? 'true' : undefined}
                    aria-label={`打开步骤：${step.displayTitle}`}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left outline-none transition-colors hover:text-accent-muted-foreground hover:[&_.text-muted-foreground]:text-accent-muted-foreground/80 focus-visible:ring-3 focus-visible:ring-ring/50"
                    onClick={() => onOpenStep(step.id)}
                  >
                    {stepStatusIcon(step)}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{step.displayTitle}</span>
                      <span className="mt-0.5 block truncate text-sm text-muted-foreground">
                        {step.summary}
                      </span>
                    </span>
                    <ChevronRight className="size-4" />
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </details>
      ) : null}
    </>
  )
}

function StepInspector({
  state,
  pending,
  canViewModelCalls,
  title,
  onClose,
}: {
  state: TraceStepDetailActionState
  pending: boolean
  canViewModelCalls: boolean
  title?: string
  onClose(): void
}) {
  const detail = state.detail
  return (
    <aside
      aria-label="轨迹 Step 详情"
      className="fixed inset-0 z-40 flex min-h-0 min-w-0 flex-col overflow-hidden border-l bg-card md:static md:z-auto md:w-[46%] md:max-w-[42rem] md:shrink-0"
    >
      <header className="flex min-h-14 shrink-0 items-start gap-3 bg-muted/25 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {title ?? detail?.step.title ?? '加载 Step 详情'}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {detail ? `Turn ${detail.turnId.slice(0, 8)} · Step ${detail.step.sequence}` : '请稍候'}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          autoFocus
          aria-label="关闭 Step 详情"
          onClick={onClose}
        >
          <X />
        </Button>
      </header>
      {pending ? (
        <div
          className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
          aria-live="polite"
        >
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          正在读取脱敏快照
        </div>
      ) : state.error ? (
        <div
          className="m-4 flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {state.error}
        </div>
      ) : detail ? (
        <Tabs defaultValue="summary" className="min-h-0 min-w-0 flex-1 gap-0 overflow-hidden">
          <div className="shrink-0 overflow-x-auto px-4 py-2">
            <TabsList
              variant="line"
              motion="slide"
              aria-label="Step 详情视图"
              className="gap-4 px-0"
            >
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="request">Request</TabsTrigger>
              <TabsTrigger value="response">Response</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent
            value="summary"
            motion="slide"
            className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4 wrap-anywhere [scrollbar-gutter:stable]"
          >
            <div className="grid gap-4">
              <div>
                <p className="text-base font-medium">{detail.step.summary}</p>
                <p className="mt-1 text-sm text-muted-foreground tabular-nums">
                  {stepKindLabels[detail.step.kind]} ·{' '}
                  {detail.step.completedAt
                    ? formatExactDateTime(detail.step.completedAt)
                    : '尚未结束'}
                </p>
              </div>
              {detail.step.payloadState === 'purged' ? (
                <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                  <p className="font-medium">详细内容已按保留策略清理</p>
                  <p className="mt-1 text-muted-foreground tabular-nums">
                    Turn、步骤摘要、Hash 与调用关联仍永久保留。清理时间：
                    {formatExactDateTime(detail.purgedAt)}
                  </p>
                </div>
              ) : detail.step.payloadState === 'truncated' ? (
                <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                  <p className="font-medium">详细内容超过轨迹存储上限</p>
                  <p className="mt-1 text-muted-foreground">
                    页面展示可审计预览，完整内容 Hash 和原始字节数仍保留。
                  </p>
                </div>
              ) : null}
              <div className="grid gap-1">
                <CopyableId label="Step ID" value={detail.step.id} />
                {detail.step.providerCallId ? (
                  <CopyableId label="Provider Call ID" value={detail.step.providerCallId} />
                ) : null}
              </div>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Request</dt>
                  <dd className="mt-0.5 tabular-nums">
                    {detail.requestOriginalBytes?.toLocaleString() ?? '—'} bytes
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Response</dt>
                  <dd className="mt-0.5 tabular-nums">
                    {detail.responseOriginalBytes?.toLocaleString() ?? '—'} bytes
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">脱敏</dt>
                  <dd className="mt-0.5">
                    {detail.redactions.length
                      ? `${detail.redactions.length} 处字段已在写库前移除`
                      : '未触发额外字段脱敏'}
                  </dd>
                </div>
                {detail.requestHash ? (
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">Request Hash</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">{detail.requestHash}</dd>
                  </div>
                ) : null}
                {detail.responseHash ? (
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">Response Hash</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">{detail.responseHash}</dd>
                  </div>
                ) : null}
              </dl>
              {canViewModelCalls && detail.step.providerCallId ? (
                <Link
                  className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'w-fit')}
                  href={`/dashboard/settings/generation?section=calls&callId=${encodeURIComponent(detail.step.providerCallId)}`}
                >
                  查看调用技术信息
                  <ExternalLink data-icon="inline-end" />
                </Link>
              ) : null}
            </div>
          </TabsContent>
          <TabsContent
            value="request"
            motion="slide"
            className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4 wrap-anywhere [scrollbar-gutter:stable]"
          >
            <SnapshotViewer value={detail.request} />
          </TabsContent>
          <TabsContent
            value="response"
            motion="slide"
            className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-4 wrap-anywhere [scrollbar-gutter:stable]"
          >
            <SnapshotViewer value={detail.response} />
          </TabsContent>
        </Tabs>
      ) : null}
    </aside>
  )
}

export function AgentTurnTracePanel({
  conversationId,
  turns,
  focusTurnId,
  focusStepId,
  canViewModelCalls,
  onShowReply,
}: {
  conversationId?: string
  turns: SchemeAgentTurnDto[]
  focusTurnId?: string
  focusStepId?: string
  canViewModelCalls: boolean
  onShowReply?: (userMessageId: string) => void
}) {
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  const [detailState, setDetailState] = useState<TraceStepDetailActionState>({})
  const [detailPending, startDetailTransition] = useTransition()
  const consumedFocusRef = useRef<string | undefined>(undefined)
  const stepButtonRefs = useRef(new Map<string, HTMLButtonElement>())

  const openStep = useCallback(
    (stepId: string) => {
      if (!conversationId) return
      setSelectedStepId(stepId)
      setDetailState({})
      startDetailTransition(async () => {
        setDetailState(await getTraceStepDetailAction({ conversationId, stepId }))
      })
    },
    [conversationId],
  )

  useEffect(() => {
    if (!conversationId || !focusStepId) return
    const focusKey = `${conversationId}:${focusStepId}`
    if (consumedFocusRef.current === focusKey) return
    consumedFocusRef.current = focusKey
    openStep(focusStepId)
  }, [conversationId, focusStepId, openStep])

  // A deep link may name only the Step; open the Turn that contains it.
  const openTurnId =
    focusTurnId ??
    (focusStepId
      ? turns.find((turn) => turn.steps?.some((step) => step.id === focusStepId))?.id
      : undefined)
  const scrolledTurnRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!openTurnId || scrolledTurnRef.current === openTurnId) return
    scrolledTurnRef.current = openTurnId
    document.getElementById(`turn-${openTurnId}`)?.scrollIntoView({ block: 'start' })
  }, [openTurnId])

  if (turns.length === 0) {
    return (
      <div className="flex min-h-72 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <ListTree className="size-7" />
        <p className="text-base font-semibold text-foreground">还没有轨迹</p>
        <p className="max-w-md text-sm leading-5">
          发送消息后，这里会按 Turn 记录上下文、你的输入、Assistant Step 和最终结果。
        </p>
      </div>
    )
  }

  return (
    <div data-slot="agent-turn-trace-panel" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0 px-4 py-3 text-sm text-muted-foreground md:px-8 xl:px-10">
          <div className="mx-auto flex w-full max-w-220 flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="tabular-nums">共 {turns.length} 个 Turn · 仅展示已持久化的脱敏事实</p>
            {conversationId ? <CopyableId label="Conversation ID" value={conversationId} /> : null}
          </div>
        </div>
        <div
          data-slot="agent-turn-trace-scroll-area"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 md:px-8 xl:px-10 [scrollbar-gutter:stable]"
        >
          <div className="mx-auto w-full max-w-220 divide-y">
            {turns.map((turn) => {
              const status = turnStatus(turn)
              return (
                <details
                  id={`turn-${turn.id}`}
                  key={turn.id}
                  className="group scroll-mt-4 py-4"
                  open={openTurnId === turn.id ? true : undefined}
                >
                  <summary className="grid min-h-11 cursor-pointer list-none grid-cols-[1.75rem_minmax(0,1fr)_1rem] items-start gap-x-3 gap-y-2 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
                    <span className="flex size-7 items-center justify-center rounded-md bg-accent-muted text-sm font-semibold text-accent-muted-foreground tabular-nums">
                      {turn.sequence}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-base leading-7 wrap-anywhere">
                        {turn.userText}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                        <span className="tabular-nums">
                          {formatExactDateTime(turn.startedAt)} · {turn.steps?.length ?? 0} 个 Step
                        </span>
                        <Badge variant="status">
                          <BadgeDot tone={status.tone} active={turn.status === 'running'} />
                          <BadgeLabel>{status.label}</BadgeLabel>
                        </Badge>
                      </span>
                    </span>
                    <ChevronRight className="mt-1.5 size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
                  </summary>

                  <div className="mt-4 grid min-w-0 gap-4 wrap-anywhere">
                    <CopyableId label="Turn ID" value={turn.id} />
                    {turn.traceVersion === 'persistent' ? (
                      <TurnDecision
                        turn={turn}
                        selectedStepId={selectedStepId}
                        stepButtonRefs={stepButtonRefs}
                        onOpenStep={openStep}
                        onShowReply={onShowReply}
                      />
                    ) : (
                      <LegacyTurn turn={turn} canViewModelCalls={canViewModelCalls} />
                    )}
                  </div>
                </details>
              )
            })}
          </div>
        </div>
      </div>
      {selectedStepId ? (
        <StepInspector
          state={detailState}
          pending={detailPending}
          canViewModelCalls={canViewModelCalls}
          title={
            turns.flatMap((turn) => turn.steps ?? []).find((step) => step.id === selectedStepId)
              ?.displayTitle
          }
          onClose={() => {
            const trigger = stepButtonRefs.current.get(selectedStepId)
            setSelectedStepId(null)
            setDetailState({})
            trigger?.focus()
          }}
        />
      ) : null}
    </div>
  )
}
