'use client'

import { ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  createManualTtsForRevisionAction,
  retryFailedTtsJobsAction,
} from '@/app/dashboard/actions/tts'
import { ContentScopeCell } from '@/components/content-scope-cell'
import { TaskRevisionBadge } from '@/components/status-badges'
import {
  AudioProgress,
  audioElapsed,
  audioSegments,
  OutcomeBadge,
} from '@/components/tts-audio-status'
import { TtsBatchRow } from '@/components/tts-batch-row'
import { ExecutionNode, TtsTaskAttempts } from '@/components/tts-execution-history'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableDetail,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { formatDateTime, formatExactDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import type {
  ActiveTtsExecutionPreview,
  TtsJobDetail,
  TtsJobListItem,
  TtsJobStatus,
  TtsJobWord,
} from '@/modules/content/tts/contracts'
import { ttsJobProviderName } from '@/modules/content/tts/provider-presentation'
import {
  audioActivityDays,
  audioExecutionOutcome,
  audioExecutionScope,
  audioExecutionTitle,
  audioItemCounts,
  audioLatestActivity,
  audioTaskActivityDay,
} from '@/modules/content/tts/task-presentation'

const itemStatusLabels: Record<TtsJobStatus, string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已生成',
  failed: '生成失败',
  cancelled: '已取消',
}

export const ttsJobTriggerLabels = {
  automatic: '自动生成',
  manual: '手动补全',
  external_import: '导入',
} as const

/** What started a task; replacing audio is a task of its own, not a way of completing it. */
export function ttsJobSourceLabel(job: Pick<TtsJobListItem, 'trigger' | 'replacing'>) {
  return job.trigger === 'manual' && job.replacing ? '替换音频' : ttsJobTriggerLabels[job.trigger]
}

function StatusBadge({
  status,
  label,
  resolved = false,
}: {
  status: TtsJobStatus
  label: string
  resolved?: boolean
}) {
  return (
    <Badge variant="status">
      <BadgeDot
        tone={
          resolved
            ? 'neutral'
            : status === 'succeeded'
              ? 'success'
              : status === 'failed'
                ? 'destructive'
                : status === 'running'
                  ? 'accent'
                  : 'neutral'
        }
        active={!resolved && (status === 'running' || status === 'pending')}
      />
      <BadgeLabel>{label}</BadgeLabel>
    </Badge>
  )
}

/** A lemma linked to the exact content version an audio item voiced. */
function WordLink({ word, showVersion = true }: { word: TtsJobWord; showVersion?: boolean }) {
  return (
    <Link
      href={`/dashboard/words/${word.wordId}${word.revisionId ? `?revision=${word.revisionId}` : ''}`}
      className="ctxa-type-word min-w-0 font-medium wrap-break-word underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-ring"
      lang="en"
    >
      {word.lemma}
      {showVersion && word.revisionNumber ? (
        <span className="ml-1 text-xs text-muted-foreground">v{word.revisionNumber}</span>
      ) : null}
    </Link>
  )
}

/** Word identity and execution context stay together in the first column. */
function TtsJobWords({
  job,
  expanded,
  onToggle,
  panelId,
}: {
  job: TtsJobListItem
  expanded: boolean
  onToggle: () => void
  panelId: string
}) {
  const count = job.attemptCount ?? job.attempts?.length ?? 1
  // The service is the latest execution's; with one execution there is no "latest" to qualify.
  const summary = [
    // Automatic audio follows a scheme; naming it lets the task be traced to its content batch.
    job.schemeName ? `随方案 · ${job.schemeName}` : ttsJobSourceLabel(job),
    count > 1 ? `含 ${count} 次执行` : '首次执行',
    count > 1 && job.execution ? `最近 ${ttsJobProviderName(job)}` : ttsJobProviderName(job),
  ].join(' · ')
  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        data-slot="audio-task-fold"
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={`${expanded ? '收起' : '展开'} ${job.words.map((word) => word.lemma).join('、') || '音频任务'} 的历次执行记录`}
        onClick={onToggle}
        className="-ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md p-1 text-muted-foreground outline-none hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform duration-200 ease-(--ease-out) in-aria-expanded:rotate-90 motion-reduce:transition-none"
        />
      </button>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {job.words.length ? (
            job.words.map((word) => (
              <span
                key={`${word.wordId}:${word.revisionId ?? 'unresolved'}`}
                className="inline-flex max-w-full items-center gap-2 whitespace-normal"
              >
                <WordLink word={word} showVersion={false} />
                {word.revisionId && word.revisionNumber ? (
                  <Link
                    href={`/dashboard/words/${word.wordId}?revision=${word.revisionId}#generated-content`}
                    aria-label={`查看 ${word.lemma} 的 v${word.revisionNumber} 内容${word.revisionStatus ? `（${{ draft: '草稿', in_review: '待审核', approved: '已批准' }[word.revisionStatus]}）` : ''}`}
                    className="inline-flex rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>[data-slot=badge]]:hover:bg-muted"
                  >
                    <TaskRevisionBadge
                      status={word.revisionStatus}
                      revisionNumber={word.revisionNumber}
                    />
                  </Link>
                ) : job.taskWordId ? (
                  // Pronunciation belongs to the word, so it stands where a version would.
                  <Badge variant="outline" className="text-muted-foreground dark:border-border">
                    单词发音
                  </Badge>
                ) : null}
              </span>
            ))
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
          {job.wordCount > job.words.length ? (
            <span className="text-xs text-muted-foreground">等 {job.wordCount} 个词条</span>
          ) : null}
        </div>
        <span className="truncate text-xs text-muted-foreground" title={summary}>
          {summary}
        </span>
      </div>
    </div>
  )
}

function ItemProgress({ job }: { job: TtsJobListItem }) {
  if (job.failureResolved)
    return <span className="text-xs text-muted-foreground">原失败音频已补齐</span>
  if (job.itemCount === 0)
    return (
      <span className="text-xs text-muted-foreground">
        {job.recoveredRevisionId ? '内容已就绪' : '未发起合成'}
      </span>
    )
  return (
    <AudioProgress
      counts={audioItemCounts(job)}
      total={job.itemCount}
      unit="项音频"
      label={`${job.words.map((word) => word.lemma).join('、') || '音频任务'}执行进度`}
    />
  )
}

function AudioTableHeader() {
  return (
    <>
      <colgroup>
        <col className="w-8/25" />
        <col className="w-11/100" />
        <col className="w-9/50" />
        <col className="w-11/100" />
        <col className="w-7/100" />
        <col className="w-1/10" />
        <col className="w-11/100" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>词条任务</TableHead>
          <TableHead>用途 · 主题</TableHead>
          <TableHead>进度</TableHead>
          <TableHead>最近活动</TableHead>
          <TableHead>最近耗时</TableHead>
          <TableHead>提交时间</TableHead>
          <TableHead className="text-right">操作</TableHead>
        </TableRow>
      </TableHeader>
    </>
  )
}

export function TtsJobList({
  jobs,
  detailHref,
  batchHref,
  onOpen,
  filtered = false,
  onRetry,
  retrying = false,
}: {
  jobs: TtsJobListItem[]
  detailHref: (jobId: string, revisionId?: string | null, attemptId?: string) => string
  /** Opens a bulk operation (#273); its row stands for every word it covered. */
  batchHref?: (batchId: string) => string
  onOpen?: (trigger: HTMLAnchorElement) => void
  filtered?: boolean
  onRetry?: (jobId: string, revisionId?: string | null) => void
  retrying?: boolean
}) {
  const [expandedTasks, setExpandedTasks] = useState<ReadonlySet<string>>(new Set())
  const toggleTask = (key: string) =>
    setExpandedTasks((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const [toggledDays, setToggledDays] = useState<ReadonlySet<string>>(new Set())
  const sorted = [...jobs].sort(
    (a, b) =>
      new Date(b.updatedAt ?? b.completedAt ?? b.createdAt).getTime() -
      new Date(a.updatedAt ?? a.completedAt ?? a.createdAt).getTime(),
  )
  const groups = audioActivityDays
    .map(({ day, label }) => ({
      day,
      label,
      jobs: sorted.filter((job) => audioTaskActivityDay(job) === day),
    }))
    .filter((group) => group.jobs.length > 0)
  if (!jobs.length)
    return (
      <section aria-label="内容音频任务" className="min-w-0 rounded-lg border bg-card">
        <Table className="min-w-6xl table-fixed">
          <AudioTableHeader />
          <TableBody>
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={7} className="h-64 whitespace-normal">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>
                      {filtered ? '没有符合条件的音频任务' : '尚未创建内容音频任务'}
                    </EmptyTitle>
                    <EmptyDescription>
                      {filtered ? '请调整筛选条件。' : '创建音频任务后，会在这里显示处理状态。'}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </section>
    )
  return (
    <section aria-label="内容音频任务" className="flex min-w-0 flex-col gap-4">
      {groups.map((group) => {
        const open = (group.day === 'earlier' && groups.length > 1) === toggledDays.has(group.day)
        const active = group.jobs.filter(
          (job) => ['pending', 'running'].includes(job.status) && !job.failureResolved,
        ).length
        const attention = group.jobs.filter(
          (job) => !job.failureResolved && ['failed', 'cancelled'].includes(job.status),
        ).length
        const id = `audio-tasks-${group.day}`
        return (
          <section
            key={group.day}
            aria-label={group.label}
            data-activity-day={group.day}
            className="flex min-w-0 flex-col gap-2"
          >
            <h2>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={id}
                onClick={() =>
                  setToggledDays((days) => {
                    const next = new Set(days)
                    if (next.has(group.day)) next.delete(group.day)
                    else next.add(group.day)
                    return next
                  })
                }
                className="flex min-h-8 max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--ease-out) in-aria-expanded:rotate-90 motion-reduce:transition-none"
                />
                <span className="font-medium">{group.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {group.jobs.length} 个音频任务 · 共{' '}
                  {group.jobs.reduce((sum, job) => sum + job.itemCount, 0)} 项音频
                  {active > 0 && ` · 进行中 ${active}`}
                </span>
                {attention > 0 && (
                  <span className="text-xs text-warning tabular-nums">· 需关注 {attention}</span>
                )}
              </button>
            </h2>
            {open && (
              <div id={id} className="min-w-0 rounded-lg border bg-card">
                <Table className="min-w-6xl table-fixed">
                  <TableCaption className="sr-only">{group.label}的音频任务</TableCaption>
                  <AudioTableHeader />
                  <TableBody>
                    {group.jobs.map((job) => {
                      const activity = audioLatestActivity(job)
                      const key = job.taskKey ?? job.id
                      const expanded = expandedTasks.has(key)
                      const panelId = `audio-task-attempts-${key}`
                      if (job.batch && batchHref)
                        return (
                          <TtsBatchRow
                            key={key}
                            job={job}
                            batch={job.batch}
                            href={batchHref(job.batch.id)}
                            onOpen={onOpen}
                            onRetry={onRetry ? () => onRetry(job.id, null) : undefined}
                            retrying={retrying}
                          />
                        )
                      return (
                        <Fragment key={key}>
                          <TableRow>
                            <TableCell>
                              <TtsJobWords
                                job={job}
                                expanded={expanded}
                                panelId={panelId}
                                onToggle={() => toggleTask(key)}
                              />
                            </TableCell>
                            <TableCell className="whitespace-normal">
                              <ContentScopeCell scopes={job.words} />
                            </TableCell>
                            <TableCell>
                              <div
                                className="flex flex-col gap-1"
                                title={
                                  !job.failureResolved
                                    ? (job.failureReason ?? undefined)
                                    : undefined
                                }
                              >
                                <ItemProgress job={job} />
                                {job.waitingForProvider &&
                                  job.status === 'pending' &&
                                  !job.failureResolved && (
                                    <span className="text-xs text-muted-foreground">
                                      等待语音服务恢复
                                    </span>
                                  )}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-normal tabular-nums">
                              <div className="flex min-w-0 flex-col gap-1 text-xs">
                                <span className={activity.failed ? 'text-destructive' : undefined}>
                                  {activity.text}
                                </span>
                                <time
                                  dateTime={activity.at.toISOString()}
                                  title={formatExactDateTime(activity.at)}
                                  className="text-muted-foreground tabular-nums"
                                >
                                  {formatDateTime(activity.at)}
                                </time>
                              </div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground tabular-nums">
                              {audioElapsed(
                                activity.latest.startedAt,
                                activity.latest.completedAt,
                                activity.active,
                              )}
                            </TableCell>
                            <TableCell className="whitespace-normal text-xs text-muted-foreground tabular-nums">
                              <time
                                className="tabular-nums"
                                dateTime={new Date(job.createdAt).toISOString()}
                              >
                                {formatDateTime(job.createdAt)}
                              </time>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                {job.status === 'failed' &&
                                !job.failureResolved &&
                                (job.failedCount > 0 || job.failureReason) &&
                                onRetry ? (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={retrying || Boolean(job.retryBlockedReason)}
                                    title={job.retryBlockedReason ?? undefined}
                                    onClick={() =>
                                      onRetry(job.id, job.taskRevisionId ?? job.taskWordId)
                                    }
                                  >
                                    重试
                                  </Button>
                                ) : null}
                                <Button
                                  variant="outline"
                                  size="sm"
                                  render={
                                    <Link
                                      href={detailHref(
                                        job.id,
                                        job.taskRevisionId ?? job.taskWordId,
                                      )}
                                      scroll={false}
                                      aria-haspopup="dialog"
                                      aria-label={`查看 ${job.words.map((word) => word.lemma).join('、') || '音频任务'} 的音频执行明细`}
                                      onClick={(event) => onOpen?.(event.currentTarget)}
                                    />
                                  }
                                >
                                  查看
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                          {expanded && (
                            <TableRow id={panelId} className="hover:bg-transparent">
                              <TableCell colSpan={7} className="whitespace-normal bg-muted/30 p-3">
                                <TableDetail>
                                  <TtsTaskAttempts
                                    job={job}
                                    detailHref={detailHref}
                                    onOpen={onOpen}
                                  />
                                </TableDetail>
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        )
      })}
    </section>
  )
}

function ExecutionTechnical({ detail }: { detail: TtsJobDetail }) {
  return (
    <>
      {detail.job.execution && (
        <details className="group/technical border-t pt-3 text-sm">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 transition-transform duration-150 group-open/technical:rotate-90 motion-reduce:transition-none"
            />
            技术信息
          </summary>
          <div className="mt-2 grid gap-2 wrap-anywhere">
            <p>{ttsJobProviderName(detail.job)}</p>
            {detail.job.execution.schemaVersion === 'tts-execution-snapshot.v1' ? (
              <p>{detail.job.voiceCode}</p>
            ) : (
              detail.job.execution.voices.map((voice) => (
                <div key={voice.voiceVersionId}>
                  <p>
                    {'accent' in voice
                      ? `${voice.accent === 'american' ? '美式英语' : '英式英语'} · `
                      : null}
                    {'displayName' in voice
                      ? (voice.displayName ?? voice.voiceCode)
                      : voice.voiceCode}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    供应商音色 ID：{voice.supplierVoiceId ?? '不适用（使用参考音频）'}
                  </p>
                  {'synthesisModel' in voice && (
                    <p className="text-xs text-muted-foreground">
                      模型：{voice.synthesisModel ?? '服务端未提供型号'}
                    </p>
                  )}
                  {'reference' in voice && voice.reference && (
                    <p className="text-xs text-muted-foreground">
                      参考音频：{voice.reference.assetId} · SHA-256 {voice.reference.sha256}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        </details>
      )}
    </>
  )
}

export function TtsJobItemList({
  detail,
  canRetry = false,
  execution = { mode: 'unavailable' },
  showTechnical = true,
  focusAttemptId,
}: {
  detail: TtsJobDetail
  focusAttemptId?: string
  compact?: boolean
  canRetry?: boolean
  execution?: ActiveTtsExecutionPreview
  showTechnical?: boolean
}) {
  const attempts = [...(detail.attempts?.length ? detail.attempts : [detail])].sort(
    (a, b) => new Date(b.job.createdAt).getTime() - new Date(a.job.createdAt).getTime(),
  )
  const targetId = attempts.find((attempt) => attempt.job.id === focusAttemptId)?.job.id
  const [expanded, setExpanded] = useState<string[]>([targetId ?? attempts[0]?.job.id ?? ''])
  const targetRow = useRef<HTMLLIElement>(null)
  const [highlighted, setHighlighted] = useState(Boolean(targetId))
  useEffect(() => {
    const row = targetRow.current
    if (!targetId || !row) return
    const frame = requestAnimationFrame(() =>
      row.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      }),
    )
    const timer = window.setTimeout(() => setHighlighted(false), 1600)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [targetId])
  const [selection, setSelection] = useState<
    | {
        jobId: string
        itemId?: string
        revisionId?: string
        wordId?: string
        slotInstanceKey?: string
        label: string
      }[]
    | null
  >(null)
  const [mode, setMode] = useState<'retry' | 'replace'>('retry')
  const [replaceAll, setReplaceAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const router = useRouter()
  const currentSlots = new Map<string, string>()
  for (const attempt of attempts)
    for (const item of attempt.items) {
      const key = `${item.revisionId ?? item.wordId}:${item.slotInstanceKey ?? item.label}`
      if (!currentSlots.has(key)) currentSlots.set(key, item.id)
    }
  const retryable = attempts.flatMap((attempt) =>
    attempt.items
      .filter(
        (item) =>
          item.status === 'failed' &&
          currentSlots.get(
            `${item.revisionId ?? item.wordId}:${item.slotInstanceKey ?? item.label}`,
          ) === item.id &&
          !detail.job.failureResolved &&
          !detail.job.retryBlockedReason,
      )
      .map((item) => ({
        jobId: attempt.job.id,
        itemId: item.id,
        revisionId: item.revisionId ?? item.wordId,
        label: item.label,
      })),
  )
  const currentItems = attempts
    .flatMap((attempt) => attempt.items)
    .filter(
      (item) =>
        currentSlots.get(
          `${item.revisionId ?? item.wordId}:${item.slotInstanceKey ?? item.label}`,
        ) === item.id,
    )
  const counts = audioItemCounts(detail.job)
  const processing =
    currentItems.some((item) => ['pending', 'running'].includes(item.status)) ||
    attempts.some((attempt) => ['pending', 'running'].includes(attempt.job.status))
  const regenerationWords = [
    ...new Map(detail.job.words.map((word) => [word.revisionId ?? word.wordId, word])).values(),
  ]
  const chooseRetry = (entries: NonNullable<typeof selection>) => {
    setMode('retry')
    setReplaceAll(false)
    setSelection(entries)
  }
  const chooseRegeneration = (item?: (typeof currentItems)[number]) => {
    setMode('replace')
    setReplaceAll(!item)
    setSelection(
      item
        ? [
            {
              jobId: detail.job.id,
              revisionId: item.revisionId ?? undefined,
              wordId: item.wordId,
              slotInstanceKey: item.slotInstanceKey,
              label: item.label,
            },
          ]
        : regenerationWords.map((word) => ({
            jobId: detail.job.id,
            revisionId: word.revisionId ?? undefined,
            wordId: word.wordId,
            label: word.lemma,
          })),
    )
  }
  const retry = async () => {
    if (!selection || lock.current) return
    lock.current = true
    setBusy(true)
    try {
      if (mode === 'replace') {
        for (const entry of selection) {
          if (!entry.wordId) continue
          const form = new FormData()
          if (!replaceAll && entry.slotInstanceKey)
            form.append('slotInstanceKey', entry.slotInstanceKey)
          const result = await createManualTtsForRevisionAction(
            entry.wordId,
            entry.revisionId ?? null,
            'replace',
            {},
            form,
          )
          if (result.error) toast.error(result.error)
          if (result.success) toast.success(result.success)
        }
      } else {
        const groups = new Map<string, typeof selection>()
        for (const entry of selection)
          groups.set(entry.jobId, [...(groups.get(entry.jobId) ?? []), entry])
        for (const [jobId, entries] of groups) {
          const result = await retryFailedTtsJobsAction(
            [jobId],
            [...new Set(entries.flatMap((entry) => (entry.revisionId ? [entry.revisionId] : [])))],
            entries.flatMap((entry) => (entry.itemId ? [entry.itemId] : [])),
          )
          if (result.error) toast.error(result.error)
          if (result.success) toast.success(result.success)
        }
      }
      setSelection(null)
      router.refresh()
    } catch {
      toast.error('音频重试暂时不可用，请稍后再试。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
      <div className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        {detail.job.words.map((word) => (
          <WordLink key={`${word.wordId}:${word.revisionId}`} word={word} />
        ))}
      </div>
      <section
        aria-label="音频项概况"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3"
      >
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">音频项概况</h3>
          <span className="text-xs text-muted-foreground tabular-nums">
            成功 {detail.job.succeededCount} / {detail.job.itemCount} 项
            {audioSegments
              .filter((segment) => segment.key !== 'succeeded' && counts[segment.key] > 0)
              .map((segment) => (
                <span key={segment.key}>
                  {' '}
                  · {segment.label} {counts[segment.key]} 项
                </span>
              ))}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canRetry && (
            <Button
              size="sm"
              variant="outline"
              disabled={
                busy || processing || !regenerationWords.length || !ttsExecutionReady(execution)
              }
              title={processing ? '音频正在处理中，完成后可重新生成' : undefined}
              onClick={() => chooseRegeneration()}
            >
              重新生成全部音频
            </Button>
          )}
          {canRetry && retryable.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !ttsExecutionReady(execution)}
              onClick={() => chooseRetry(retryable)}
            >
              重试失败音频（{retryable.length}）
            </Button>
          )}
        </div>
      </section>
      <section aria-label="执行记录" className="flex min-w-0 flex-col gap-2">
        <h3 className="text-sm font-medium">
          执行记录
          <span className="text-xs font-normal text-muted-foreground tabular-nums">
            {' '}
            · {attempts.length} 次
          </span>
        </h3>
        <ol className="flex min-w-0 flex-col" data-slot="tts-executions-timeline">
          {attempts.map((attempt, index) => {
            const open = expanded.includes(attempt.job.id)
            const id = `tts-execution-${attempt.job.id}`
            const title = audioExecutionTitle(attempt.job, attempts.length - index)
            const outcome = audioExecutionOutcome(attempt.job)
            const scope = audioExecutionScope(
              {
                itemCount: attempt.items.length,
                itemLabels: attempt.items.map((item) => item.label),
              },
              detail.job.itemCount,
            )
            const failed = attempt.items.filter((item) => item.status === 'failed')
            const failure = failed[0]
              ? `${attempt.items.length > 1 ? `${failed[0].label}${failed.length > 1 ? ` 等 ${failed.length} 项` : ''}：` : ''}${failed[0].error ?? '生成失败'}`
              : attempt.items.length
                ? null
                : (attempt.job.failureReason ?? null)
            const newest = index === 0
            const oldest = index === attempts.length - 1
            return (
              <li
                key={attempt.job.id}
                ref={attempt.job.id === targetId ? targetRow : undefined}
                className="relative flex gap-3 pb-3 last:pb-0"
              >
                <div
                  aria-hidden="true"
                  className="relative flex w-3.5 shrink-0 justify-center pt-4"
                >
                  {newest && oldest ? null : (
                    <span
                      className={cn(
                        'absolute left-1/2 w-px -translate-x-1/2 bg-border',
                        newest ? 'top-5 bottom-0' : oldest ? 'top-0 h-5' : 'inset-y-0',
                      )}
                    />
                  )}
                  <ExecutionNode outcome={outcome} latest={newest} />
                </div>
                <div
                  data-tts-highlighted={(attempt.job.id === targetId && highlighted) || undefined}
                  className={cn(
                    'min-w-0 flex-1 overflow-hidden rounded-lg border bg-card data-[tts-highlighted=true]:ring-1 data-[tts-highlighted=true]:ring-ring/40 motion-safe:transition-shadow motion-safe:duration-300 motion-reduce:transition-none',
                    newest && attempts.length > 1 && 'border-accent/40',
                  )}
                >
                  <button
                    type="button"
                    className="group/execution flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent-muted/50 focus-visible:bg-accent-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                    aria-label={`${open ? '收起' : '展开'}${title}的音频明细`}
                    aria-expanded={open}
                    aria-controls={id}
                    onClick={() =>
                      setExpanded((previous) =>
                        open
                          ? previous.filter((value) => value !== attempt.job.id)
                          : [...previous, attempt.job.id],
                      )
                    }
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <ChevronRight
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-aria-expanded/execution:rotate-90 group-aria-expanded/execution:text-foreground motion-reduce:transition-none"
                        />
                        <span className="font-medium">{title}</span>
                        {newest && attempts.length > 1 ? (
                          <Badge variant="secondary">
                            <BadgeLabel>最新</BadgeLabel>
                          </Badge>
                        ) : null}
                        <span className="text-xs text-muted-foreground wrap-anywhere">
                          {scope.text}
                        </span>
                        {scope.badge ? (
                          <Badge variant="outline" className="tabular-nums">
                            <BadgeLabel>{scope.badge}</BadgeLabel>
                          </Badge>
                        ) : null}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums wrap-anywhere">
                        {ttsJobProviderName(attempt.job)} · 耗时{' '}
                        {audioElapsed(
                          attempt.job.startedAt,
                          attempt.job.completedAt,
                          outcome === 'running' || outcome === 'queued',
                        )}{' '}
                        · {formatExactDateTime(attempt.job.createdAt)}
                      </span>
                      {failure && outcome !== 'succeeded' ? (
                        <span className="text-xs text-destructive wrap-anywhere">{failure}</span>
                      ) : null}
                    </span>
                    <OutcomeBadge outcome={outcome} />
                  </button>
                  <div id={id} hidden={!open} className="border-t bg-muted/30 p-3">
                    {attempt.items.length ? (
                      <>
                        <Table>
                          <TableCaption className="sr-only">本次执行的全部音频</TableCaption>
                          <TableHeader>
                            <TableRow>
                              <TableHead>音频名称</TableHead>
                              <TableHead>状态</TableHead>
                              <TableHead>耗时</TableHead>
                              <TableHead>完成时间</TableHead>
                              <TableHead>失败原因</TableHead>
                              {canRetry && <TableHead className="text-right">操作</TableHead>}
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {attempt.items.map((item) => {
                              const entry = retryable.find((value) => value.itemId === item.id)
                              return (
                                <TableRow key={item.id}>
                                  <TableCell className="min-w-24 whitespace-normal">
                                    {item.label}
                                  </TableCell>
                                  <TableCell>
                                    <StatusBadge
                                      status={item.status}
                                      label={itemStatusLabels[item.status]}
                                    />
                                  </TableCell>
                                  <TableCell className="tabular-nums">
                                    {audioElapsed(
                                      item.startedAt,
                                      item.completedAt,
                                      ['pending', 'running'].includes(item.status),
                                    )}
                                  </TableCell>
                                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                                    {item.status === 'succeeded' && item.completedAt
                                      ? formatExactDateTime(item.completedAt)
                                      : '—'}
                                  </TableCell>
                                  <TableCell className="min-w-32 max-w-72 whitespace-normal text-xs text-muted-foreground wrap-anywhere">
                                    {item.status === 'failed' ? (item.error ?? '生成失败') : '—'}
                                  </TableCell>
                                  {canRetry && (
                                    <TableCell className="text-right">
                                      {entry ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          aria-label={`重试${item.label}`}
                                          disabled={busy || !ttsExecutionReady(execution)}
                                          onClick={() => chooseRetry([entry])}
                                        >
                                          重试
                                        </Button>
                                      ) : item.status === 'succeeded' &&
                                        currentSlots.get(
                                          `${item.revisionId ?? item.wordId}:${item.slotInstanceKey ?? item.label}`,
                                        ) === item.id &&
                                        item.slotInstanceKey ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          aria-label={`重新生成${item.label}`}
                                          disabled={
                                            busy || processing || !ttsExecutionReady(execution)
                                          }
                                          onClick={() => chooseRegeneration(item)}
                                        >
                                          重新生成
                                        </Button>
                                      ) : (
                                        '—'
                                      )}
                                    </TableCell>
                                  )}
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                        <p className="mt-2 text-right text-xs text-muted-foreground">
                          全部音频 · {attempt.items.length} 项
                        </p>
                      </>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {attempt.job.failureReason ?? '暂无音频明细'}
                        {attempt.job.retryBlockedReason
                          ? ` · ${attempt.job.retryBlockedReason}`
                          : ''}
                      </p>
                    )}
                    {showTechnical && (
                      <div className="mt-4">
                        <ExecutionTechnical detail={attempt} />
                      </div>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      </section>
      <AlertDialog
        open={selection !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setSelection(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {mode === 'replace'
                ? replaceAll
                  ? '重新生成全部音频？'
                  : '重新生成所选音频？'
                : `重试 ${selection?.length ?? 0} 项音频？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mode === 'replace'
                ? '使用当前启用的语音服务，重新生成原内容版本的音频。新音频成功后替换当前音频，失败时保留旧音频。可能产生请求费用。'
                : '使用当前启用的语音服务，为原内容版本补全所选音频。会向服务商发起请求，可能产生费用。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm wrap-anywhere">
            {selection?.map((entry) => entry.label).join('、')}
          </p>
          <TtsExecutionSummary execution={execution} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <Button
              variant={mode === 'replace' ? 'destructive' : 'default'}
              disabled={busy || !ttsExecutionReady(execution)}
              onClick={retry}
            >
              {busy ? '正在提交…' : mode === 'replace' ? '确认重新生成' : '确认重试'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
