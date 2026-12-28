'use client'

import {
  Ban,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import {
  ContentModelLabel,
  contentModelOptionLabel,
} from '@/components/agent/subscription-vendor-logo'
import { TaskExecutionRecord } from '@/components/agent/task-execution-record'
import { BulkSelectionActions } from '@/components/bulk-selection'
import { ContentQualityReason } from '@/components/content-quality-report'
import { ContentScopeCell } from '@/components/content-scope-cell'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import { pendingPanelProps, usePendingTabs } from '@/components/pending-navigation'
import { QualityGrade } from '@/components/quality-grade'
import { SheetActions } from '@/components/sheet-layout'
import { TaskRevisionBadge, TaskStatusBadge } from '@/components/status-badges'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge, BadgeDot } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
import { ProgressRoot, ProgressTrack } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableDetail,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { formatExactDateTime } from '@/lib/format'
import type { SelectableContentModel } from '@/modules/content/generation/execution-model-service'
import {
  BATCH_TASK_PREVIEW,
  outputStopText,
  repetitionStopText,
  summarizeTaskCalls,
  TASK_RUN_PAGE_SIZE,
  type TaskCenterQuery,
  taskCallStatusLabels,
  taskCenterHref,
  taskRunError,
  taskRunGradeLabels,
  taskRunLabels,
  taskRunList,
  taskStageNameLabels,
  taskStageStatusLabels,
} from '@/modules/content/generation/task-center-presentation'
import type {
  GenerationTaskActivityDay,
  GenerationTaskBatchDto,
  GenerationTaskRunDto,
  GenerationTaskWordTaskDto,
} from '@/modules/content/generation/task-center-service'
import { MAX_WORD_SEARCH_LENGTH } from '@/modules/content/word-rules'

const EMPTY_RUN_IDS: readonly string[] = []

export type TaskControls = {
  busy: boolean
  pendingRunIds: string[]
  onCancel: (runId: string) => void
  onRepeat: (runIds: string[], note: string, modelVersionId?: string) => void
  models?: SelectableContentModel[]
  canWrite: boolean
  canViewTechnicalDetails: boolean
  canReadAudit?: boolean
  /** Lets the page pause background refreshes while a confirmation is open. */
  onDialogChange?: (open: boolean) => void
}

/** Reports an open confirmation until it closes or its row disappears. */
function useReportDialog(open: boolean, onDialogChange?: (open: boolean) => void) {
  useEffect(() => {
    if (!open || !onDialogChange) return
    onDialogChange(true)
    return () => onDialogChange(false)
  }, [open, onDialogChange])
}

/** Word-task states in bar order; queued tasks leave the track itself showing. */
const progressSegments = [
  { key: 'succeeded', label: '成功', bar: 'bg-accent', tone: 'success' },
  { key: 'running', label: '生成中', bar: 'bg-accent/40', tone: 'accent' },
  { key: 'failed', label: '失败', bar: 'bg-destructive', tone: 'destructive' },
  { key: 'cancelled', label: '取消', bar: 'bg-muted-foreground/50', tone: 'neutral' },
  { key: 'queued', label: '排队', bar: '', tone: 'neutral' },
] as const

function BatchProgress({ batch }: { batch: GenerationTaskBatchDto }) {
  const { succeeded, failed, cancelled, total } = batch.counts
  if (total === 0) {
    return <span className="text-xs text-muted-foreground">暂无生成任务</span>
  }
  const completed = succeeded + failed + cancelled
  const percent = completed === total ? 100 : Math.min(99, Math.round((completed / total) * 100))
  const results = progressSegments.filter((segment) => batch.counts[segment.key] > 0)
  return (
    <ProgressRoot
      value={percent}
      max={100}
      tone="accent"
      aria-label={`${batch.schemeName}执行进度`}
      aria-valuetext={`已处理 ${completed} / ${total} 项词条任务`}
      className="min-w-0 flex-col gap-1.5 text-xs tabular-nums"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span>
          已处理 {completed} / {total}
        </span>
        <span className="text-muted-foreground">{percent}%</span>
      </span>
      <ProgressTrack className="h-1.5">
        {progressSegments.map((segment) =>
          segment.bar && batch.counts[segment.key] > 0 ? (
            <span
              key={segment.key}
              data-progress-segment={segment.key}
              className={`h-full shrink-0 ${segment.bar}`}
              style={{ width: `${(batch.counts[segment.key] / total) * 100}%` }}
            />
          ) : null,
        )}
      </ProgressTrack>
      {results.length > 0 && (
        <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-muted-foreground">
          {results.map((segment) => (
            <span
              key={segment.key}
              data-task-count={segment.key}
              className="inline-flex items-center gap-1"
            >
              <BadgeDot
                tone={segment.tone}
                active={segment.key === 'running' || segment.key === 'queued'}
              />
              {segment.label} {batch.counts[segment.key]}
            </span>
          ))}
        </span>
      )}
    </ProgressRoot>
  )
}

const activityDays: ReadonlyArray<{ day: GenerationTaskActivityDay; label: string }> = [
  { day: 'today', label: '今天' },
  { day: 'yesterday', label: '昨天' },
  { day: 'recent', label: '近 7 天' },
  { day: 'earlier', label: '更早' },
]

const attemptOutcomeLabels: Record<
  NonNullable<GenerationTaskBatchDto['latestActivity']>['kind'],
  Record<GenerationTaskRunDto['status'], string>
> = {
  generate: {
    pending: '等待生成',
    running: '生成中',
    succeeded: '生成完成',
    failed: '生成失败',
    cancelled: '已取消',
  },
  retry: {
    pending: '等待重试',
    running: '重试中',
    succeeded: '重试完成',
    failed: '重试失败',
    cancelled: '重试已取消',
  },
  regenerate: {
    pending: '等待重新生成',
    running: '重新生成中',
    succeeded: '重新生成完成',
    failed: '重新生成失败',
    cancelled: '重新生成已取消',
  },
}

const wordTaskLabels: Record<GenerationTaskWordTaskDto['status'], string> = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已生成',
  failed: '生成失败',
  cancelled: '已取消',
}

/** Layout moves settle inside the Operate budget without overshoot. */
const ROW_LAYOUT = { type: 'spring', stiffness: 420, damping: 38, mass: 0.8 } as const

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  return seconds % 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${minutes} 分`
}

function attemptSummary(retries: number, regenerations: number): string {
  return [
    retries > 0 ? `${retries} 次重试` : '',
    regenerations > 0 ? `${regenerations} 次重新生成` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function needsAttention(batch: GenerationTaskBatchDto) {
  return ['failed', 'partially_succeeded', 'cancelled'].includes(batch.status)
}

/** Batches whose activity time changed since the last render, so their arrival can be marked. */
function useArrivedBatches(batches: GenerationTaskBatchDto[]) {
  const seen = useRef<Map<string, string> | null>(null)
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const previous = seen.current
    seen.current = new Map(batches.map((batch) => [batch.id, batch.updatedAt]))
    if (!previous) return
    const changed = batches
      // Rows new to this page (paging, filters) did not move; only changed ones arrived.
      .filter((batch) => {
        const before = previous.get(batch.id)
        return before !== undefined && before !== batch.updatedAt
      })
      .map((batch) => batch.id)
    if (changed.length === 0) return
    setArrived(new Set(changed))
    const timer = window.setTimeout(() => setArrived(new Set()), 2400)
    return () => window.clearTimeout(timer)
  }, [batches])
  return arrived
}

function BatchActivity({ batch }: { batch: GenerationTaskBatchDto }) {
  const activity = batch.latestActivity
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate">
        {activity ? (
          <>
            <span className="ctxa-type-word">{activity.lemma}</span>{' '}
            <span className={activity.status === 'failed' ? 'text-destructive' : undefined}>
              {attemptOutcomeLabels[activity.kind][activity.status]}
            </span>
          </>
        ) : (
          '等待生成'
        )}
      </span>
      <time dateTime={batch.updatedAt} className="text-xs text-muted-foreground tabular-nums">
        {formatExactDateTime(batch.updatedAt)}
      </time>
    </div>
  )
}

function WordTaskStatus({ task }: { task: GenerationTaskWordTaskDto }) {
  return <TaskStatusBadge status={task.status} label={wordTaskLabels[task.status]} />
}

function WordTaskTableHeader({
  multiPurpose,
  selection,
}: {
  multiPurpose: boolean
  selection?: ReactNode
}) {
  return (
    <TableHeader>
      <TableRow>
        {selection && <TableHead className="w-10">{selection}</TableHead>}
        <TableHead className="w-60 min-w-52">词条</TableHead>
        {multiPurpose && <TableHead className="w-32">用途 · 主题</TableHead>}
        <TableHead className="w-36">执行状态</TableHead>
        <TableHead className="w-44">内容质量等级</TableHead>
        <TableHead className="w-24">尝试</TableHead>
        <TableHead className="w-24">耗时</TableHead>
        <TableHead className="w-44">提交时间</TableHead>
      </TableRow>
    </TableHeader>
  )
}

function WordTaskTableCells({
  task,
  multiPurpose,
  status,
  attempt,
  inDetails = false,
}: {
  task: Pick<
    GenerationTaskWordTaskDto,
    | 'wordId'
    | 'lemma'
    | 'purposeName'
    | 'purposeId'
    | 'themeId'
    | 'themeName'
    | 'revision'
    | 'failureReason'
    | 'durationMs'
    | 'createdAt'
  > & { latestRegenerationFailed?: boolean }
  multiPurpose: boolean
  status: ReactNode
  attempt: string
  inDetails?: boolean
}) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const search = searchParams.toString()
  const returnTo = `${pathname}${search ? `?${search}` : ''}`
  return (
    <>
      <TableCell className="min-w-52 max-w-60 whitespace-normal">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/dashboard/words/${task.wordId}?${new URLSearchParams({ ...(task.purposeId ? { purpose: task.purposeId } : {}), ...(task.themeId ? { theme: task.themeId } : {}) })}`}
            className="ctxa-type-word min-w-0 font-medium wrap-break-word underline-offset-4 hover:underline"
            aria-label={`查看 ${task.lemma} 的内容`}
            lang="en"
          >
            {task.lemma}
          </Link>
          {task.revision ? (
            <Link
              href={`/dashboard/words/${task.wordId}?revision=${task.revision.id}#generated-content`}
              aria-label={`查看 ${task.lemma} 的 v${task.revision.number} 内容（${{ draft: '草稿', in_review: '待审核', approved: '已批准' }[task.revision.status]}）`}
              className="inline-flex rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>[data-slot=badge]]:hover:bg-muted"
            >
              <TaskRevisionBadge
                status={task.revision.status}
                revisionNumber={task.revision.number}
              />
            </Link>
          ) : null}
        </div>
      </TableCell>
      {multiPurpose && (
        <TableCell className="whitespace-normal">
          <ContentScopeCell
            scopes={[{ purposeName: task.purposeName, themeName: task.themeName ?? null }]}
          />
        </TableCell>
      )}
      <TableCell className="max-w-44 whitespace-normal wrap-anywhere">
        {status}
        {task.failureReason && (
          <span
            className="mt-0.5 line-clamp-2 block text-xs text-destructive"
            title={task.failureReason}
          >
            {task.failureReason}
          </span>
        )}
        {task.latestRegenerationFailed && (
          <span className="mt-0.5 block text-xs text-warning">
            最近一次重新生成失败，原草稿保留
          </span>
        )}
      </TableCell>
      <TableCell>
        {task.revision ? (
          <span
            className={
              inDetails
                ? 'inline-flex items-center gap-2 whitespace-nowrap'
                : 'inline-flex flex-wrap items-baseline gap-2'
            }
          >
            <QualityGrade quality={task.revision.quality} />
            <ContentQualityReason
              wordId={task.wordId}
              revisionId={task.revision.id}
              returnTo={returnTo}
              label={`查看 ${task.lemma} · ${task.purposeName}${task.themeName ? ` · ${task.themeName}` : ''} · v${task.revision.number} 的质检原因`}
            />
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground tabular-nums">{attempt}</TableCell>
      <TableCell className="text-muted-foreground tabular-nums">
        {task.durationMs === null ? '—' : formatDuration(task.durationMs)}
      </TableCell>
      <TableCell className="text-muted-foreground tabular-nums">
        <time className="tabular-nums" dateTime={task.createdAt}>
          {formatExactDateTime(task.createdAt)}
        </time>
      </TableCell>
    </>
  )
}

/**
 * Batch-level problems beside the scheme name, so they never change the row height. Repetition
 * stops (ADR 0110), output stops (ADR 0122), failed regenerations and drafts graded D or F (ADR 0092) each get one badge;
 * the detail is in the badge's tooltip.
 */
function BatchAttentionBadges({ batch }: { batch: GenerationTaskBatchDto }) {
  const stopped = batch.repetitionStops.reduce((sum, stop) => sum + stop.stoppedCount, 0)
  const failures = batch.attempts.regenerationFailures
  const lowQuality = batch.taskSummary.lowQuality
  const badges = [
    batch.pausedCount > 0 && {
      key: 'paused',
      tone: 'warning' as const,
      label: '已暂停',
      title: `${batch.pausedCount} 个排队任务已暂停`,
    },
    stopped > 0 && {
      key: 'repetition',
      tone: 'warning' as const,
      label: '题材重复',
      title: batch.repetitionStops
        .map((stop) => repetitionStopText(stop, batch.repetitionStops.length > 1))
        .join('；'),
    },
    batch.outputStops.length > 0 && {
      key: 'output',
      tone: 'warning' as const,
      label: '输出异常',
      title: batch.outputStops
        .map((stop) => outputStopText(stop, batch.outputStops.length > 1))
        .join('；'),
    },
    failures > 0 && {
      key: 'regeneration',
      tone: 'warning' as const,
      label: `${failures} 项重新生成失败`,
      title: '最近一次重新生成失败的词条任务，原草稿保留',
    },
    lowQuality > 0 && {
      key: 'quality',
      tone: 'destructive' as const,
      label: `${lowQuality} 项低质量`,
      title: '内容质量为 D 或 F 的草稿',
    },
  ].filter((badge) => badge !== false)
  if (badges.length === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {badges.map((badge) => (
        <Badge
          key={badge.key}
          variant="outline"
          title={badge.title}
          data-attention={badge.key}
          className="gap-1.5 font-normal tabular-nums"
        >
          <BadgeDot tone={badge.tone} />
          {badge.label}
        </Badge>
      ))}
    </span>
  )
}

/** The word tasks of one Batch, shown when its row expands. */
export function BatchWordTasks({
  batch,
  detailsHref,
  onOpen,
}: {
  batch: GenerationTaskBatchDto
  detailsHref: string
  onOpen?: (element: HTMLAnchorElement) => void
}) {
  const shown = batch.tasks.slice(0, BATCH_TASK_PREVIEW)
  const multiPurpose = batch.taskSummary.purposeCount > 1
  return (
    <div className="flex flex-col gap-2 pt-1 pb-3 pl-8">
      {shown.length > 0 ? (
        <Table
          className={multiPurpose ? 'min-w-5xl table-fixed' : 'min-w-4xl table-fixed'}
          aria-label={`${batch.schemeName}的词条任务`}
        >
          <WordTaskTableHeader multiPurpose={multiPurpose} />
          <TableBody>
            {shown.map((task) => (
              <TableRow key={task.key} data-word-task={task.status}>
                <WordTaskTableCells
                  task={task}
                  multiPurpose={multiPurpose}
                  status={<WordTaskStatus task={task} />}
                  attempt={attemptSummary(task.retries, task.regenerations) || '首次'}
                />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <p className="text-sm text-muted-foreground">暂无生成任务</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs">
        <span className="text-muted-foreground tabular-nums">
          {batch.taskSummary.total > shown.length
            ? `显示最近更新的 ${shown.length} 项，共 ${batch.taskSummary.total} 项`
            : `共 ${batch.taskSummary.total} 项`}
        </span>
        <Button
          variant="outline"
          size="sm"
          render={
            <Link
              prefetch={false}
              scroll={false}
              href={detailsHref}
              aria-haspopup="dialog"
              onClick={(event) => onOpen?.(event.currentTarget)}
            />
          }
        >
          查看执行明细
        </Button>
      </div>
    </div>
  )
}

const MotionTableRow = motion.create(TableRow)
const BATCH_COLUMNS = 6

/** Every group's table shares these widths so columns line up down the page. */
function BatchTableHeader() {
  return (
    <>
      <colgroup>
        <col className="w-1/4" />
        <col className="w-1/10" />
        <col className="w-1/4" />
        <col className="w-3/20" />
        <col className="w-3/20" />
        <col />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>方案</TableHead>
          <TableHead>用途 · 主题</TableHead>
          <TableHead>进度</TableHead>
          <TableHead>最近活动</TableHead>
          <TableHead>提交时间</TableHead>
          <TableHead className="text-right">操作</TableHead>
        </TableRow>
      </TableHeader>
    </>
  )
}

function BatchRows({
  batch,
  query,
  expanded,
  arrived,
  reduceMotion,
  canViewTechnicalDetails,
  controls,
  onToggle,
  onOpen,
}: {
  batch: GenerationTaskBatchDto
  query: TaskCenterQuery
  expanded: boolean
  arrived: boolean
  reduceMotion: boolean
  canViewTechnicalDetails: boolean
  controls?: ReactNode
  onToggle: () => void
  onOpen?: (element: HTMLAnchorElement) => void
}) {
  const panelId = `batch-${batch.id}-tasks`
  const detailsHref = taskCenterHref(query, {
    tab: 'text',
    batch: batch.id,
    q: '',
    runPage: 1,
    view: 'all',
  })
  // Shared layout ids let a row glide between day groups, which are separate tables.
  const motionProps = reduceMotion
    ? { layout: false as const }
    : { layout: 'position' as const, transition: { layout: ROW_LAYOUT } }
  return (
    <>
      <MotionTableRow
        {...motionProps}
        layoutId={reduceMotion ? undefined : `task-batch-${batch.id}`}
        data-task-batch={batch.id}
        data-arrived={arrived || undefined}
        className="ctxa-batch-row"
      >
        <TableCell>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={onToggle}
            className="flex w-full min-w-0 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--ease-out) in-aria-expanded:rotate-90 motion-reduce:transition-none"
            />
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium" title={batch.schemeName}>
                  {batch.schemeName}
                </span>
                <BatchAttentionBadges batch={batch} />
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {[
                  `${batch.counts.total} 项词条任务`,
                  attemptSummary(batch.attempts.retries, batch.attempts.regenerations)
                    ? `含 ${attemptSummary(batch.attempts.retries, batch.attempts.regenerations)}`
                    : '',
                  canViewTechnicalDetails ? batch.model.model || '模型未记录' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </button>
        </TableCell>
        <TableCell className="whitespace-normal">
          <ContentScopeCell scopes={batch.scopes} />
        </TableCell>
        <TableCell>
          <BatchProgress batch={batch} />
        </TableCell>
        <TableCell>
          <BatchActivity batch={batch} />
        </TableCell>
        <TableCell className="text-muted-foreground tabular-nums">
          <time className="tabular-nums" dateTime={batch.createdAt}>
            {formatExactDateTime(batch.createdAt)}
          </time>
        </TableCell>
        <TableCell className="text-right">
          <span className="inline-flex items-center justify-end gap-2">
            {controls}
            <Button
              variant="outline"
              size="sm"
              render={
                <Link
                  prefetch={false}
                  scroll={false}
                  href={detailsHref}
                  aria-haspopup="dialog"
                  aria-label={`查看 ${batch.schemeName} 的执行明细`}
                  onClick={(event) => onOpen?.(event.currentTarget)}
                />
              }
            >
              查看
            </Button>
          </span>
        </TableCell>
      </MotionTableRow>
      {expanded && (
        <MotionTableRow
          {...motionProps}
          layoutId={reduceMotion ? undefined : `task-batch-${batch.id}-tasks`}
          id={panelId}
        >
          <TableCell colSpan={BATCH_COLUMNS} className="whitespace-normal">
            <TableDetail>
              <BatchWordTasks batch={batch} detailsHref={detailsHref} onOpen={onOpen} />
            </TableDetail>
          </TableCell>
        </MotionTableRow>
      )}
    </>
  )
}

/** Batches grouped by the day of their latest activity; the newest activity leads the list. */
export function BatchTaskList({
  batches,
  query,
  canWrite: _canWrite,
  canViewTechnicalDetails = false,
  batchControls,
  onOpen,
}: {
  batches: GenerationTaskBatchDto[]
  query: TaskCenterQuery
  canWrite?: boolean
  canViewTechnicalDetails?: boolean
  /** Pause and continue for one batch, beside its details link. */
  batchControls?: (batch: GenerationTaskBatchDto) => ReactNode
  onOpen?: (element: HTMLAnchorElement) => void
}) {
  const reduceMotion = useReducedMotion() ?? false
  const arrived = useArrivedBatches(batches)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [toggledDays, setToggledDays] = useState<ReadonlySet<GenerationTaskActivityDay>>(new Set())
  const filtered = Boolean(query.search) || query.status !== 'all'
  if (batches.length === 0) {
    return (
      <section aria-label="生成批次列表" className="min-w-0 rounded-lg border bg-card">
        <Table className="table-fixed">
          <BatchTableHeader />
          <TableBody>
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={BATCH_COLUMNS} className="h-64 whitespace-normal">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>{filtered ? '没有符合条件的批次' : '暂无生成任务'}</EmptyTitle>
                    <EmptyDescription>
                      {filtered
                        ? '调整或清除筛选条件后重试。'
                        : '在内容助手中确认方案后，可在此查看后台任务。'}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </section>
    )
  }
  const groups = activityDays
    .map(({ day, label }) => ({
      day,
      label,
      batches: batches.filter((batch) => batch.activityDay === day),
    }))
    .filter((group) => group.batches.length > 0)
  // Older history starts folded, unless it is all there is to show.
  const foldedByDefault = (day: GenerationTaskActivityDay) => day === 'earlier' && groups.length > 1
  const isOpen = (day: GenerationTaskActivityDay) => foldedByDefault(day) === toggledDays.has(day)
  function toggle<T>(set: ReadonlySet<T>, value: T) {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next
  }
  return (
    <section aria-label="生成批次列表" className="flex min-w-0 flex-col gap-4">
      <LayoutGroup id="task-batches">
        {groups.map((group) => {
          const open = isOpen(group.day)
          const active = group.batches.filter(
            (batch) => batch.status === 'running' || batch.status === 'pending',
          ).length
          const attention = group.batches.filter(needsAttention).length
          const tableId = `task-batches-${group.day}`
          return (
            <motion.section
              key={group.day}
              layout={reduceMotion ? false : 'position'}
              transition={{ layout: ROW_LAYOUT }}
              aria-label={group.label}
              data-activity-day={group.day}
              className="flex min-w-0 flex-col gap-2"
            >
              <h2>
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={tableId}
                  onClick={() => setToggledDays((days) => toggle(days, group.day))}
                  className="flex min-h-8 items-center gap-2 rounded-md text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--ease-out) in-aria-expanded:rotate-90 motion-reduce:transition-none"
                  />
                  <span className="font-medium">{group.label}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {group.batches.length} 个批次 ·{' '}
                    {group.batches.reduce((sum, batch) => sum + batch.counts.total, 0)} 项词条任务
                    {active > 0 && ` · 进行中 ${active}`}
                  </span>
                  {attention > 0 && (
                    <span className="text-xs text-warning tabular-nums">· 需关注 {attention}</span>
                  )}
                </button>
              </h2>
              {open && (
                <div id={tableId} className="min-w-0 rounded-lg border bg-card">
                  <Table className="min-w-5xl table-fixed">
                    <BatchTableHeader />
                    <TableBody>
                      {group.batches.map((batch) => (
                        <BatchRows
                          key={batch.id}
                          batch={batch}
                          query={query}
                          expanded={expanded.has(batch.id)}
                          arrived={arrived.has(batch.id)}
                          reduceMotion={reduceMotion}
                          canViewTechnicalDetails={canViewTechnicalDetails}
                          controls={batchControls?.(batch)}
                          onToggle={() => setExpanded((ids) => toggle(ids, batch.id))}
                          onOpen={onOpen}
                        />
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </motion.section>
          )
        })}
      </LayoutGroup>
    </section>
  )
}

export function TaskCallSummary({ calls }: { calls: GenerationTaskRunDto['calls'] }) {
  const summary = summarizeTaskCalls(calls)
  return (
    <div className="space-y-2 text-sm text-muted-foreground">
      <p>
        已记录总 Token：{summary.tokens.toLocaleString('zh-CN')}
        {summary.unknownTokens > 0 && `（${summary.unknownTokens} 次调用用量不完整）`}
      </p>
      {summary.costs.map((cost) => (
        <p key={`${cost.currency}:${cost.source}`}>
          {cost.source === 'estimated' ? '预估费用' : '供应商返回费用'}：{cost.currency}{' '}
          {(cost.micros / 1_000_000).toLocaleString('zh-CN', {
            minimumFractionDigits: 4,
            maximumFractionDigits: 6,
          })}
        </p>
      ))}
      {summary.unknownCosts > 0 && <p>{summary.unknownCosts} 次调用费用未知，未计入以上金额。</p>}
      {calls.length === 0 && <p>暂无调用记录。</p>}
    </div>
  )
}

function RunDiagnostics({ run }: { run: GenerationTaskRunDto }) {
  return (
    <div className="min-w-0 space-y-4 whitespace-normal py-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        {[
          ['执行标识', run.runId],
          ['来源执行', run.retryOfRunId ?? '首次执行'],
          ['Job 标识', run.job.id],
          ['尝试次数', `${run.job.attempts} / ${run.job.maxAttempts}`],
          ['输入协议', run.inputSchemaVersion],
          ['输入 Hash', run.inputHash],
          ['方案 Hash', run.schemeHash],
          ['本次模型', run.model ? `${run.model.provider} / ${run.model.model}` : '未记录'],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="break-all text-sm">{value}</dd>
          </div>
        ))}
      </dl>
      {run.stages.map((stage) => (
        <p key={stage.name} className="text-sm">
          {taskStageNameLabels[stage.name]} · {taskStageStatusLabels[stage.status]} · 修复{' '}
          {stage.repairCount} 次
        </p>
      ))}
      <TaskCallSummary calls={run.calls} />
      <ul className="space-y-4">
        {run.calls.map((call) => (
          <li key={call.id} className="flex flex-wrap items-center justify-between gap-6 py-2">
            <p className="min-w-0 break-all text-sm">
              {call.provider} / {call.model} · {taskCallStatusLabels[call.status]}
            </p>
            <Button
              variant="outline"
              render={
                <Link
                  href={`/dashboard/settings/generation?section=calls&callId=${encodeURIComponent(call.id)}`}
                />
              }
            >
              {call.hasDiagnostics ? '查看调用与模型响应' : '查看调用'}{' '}
              <ExternalLink aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function TaskRunStatus({ run, controls }: { run: GenerationTaskRunDto; controls: TaskControls }) {
  const [cancelOpen, setCancelOpen] = useState(false)
  useReportDialog(cancelOpen, controls.onDialogChange)
  const canCancel = controls.canWrite && ['pending', 'running'].includes(run.status)
  const badge = (
    <TaskStatusBadge
      status={run.status}
      label={run.waitingForProvider ? '等待模型服务恢复' : wordTaskLabels[run.status]}
    >
      {canCancel && <ChevronDown aria-hidden="true" className="size-3" />}
    </TaskStatusBadge>
  )
  if (!canCancel) return badge
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              // No padding of its own, so the badge lines up with the plain badges in other rows.
              className="h-auto rounded-full p-0 hover:bg-transparent aria-expanded:bg-transparent [&>[data-slot=badge]]:hover:bg-muted aria-expanded:[&>[data-slot=badge]]:bg-muted"
              disabled={controls.busy}
              aria-label={`${run.lemma}：${taskRunLabels[run.status]}，可取消任务`}
            />
          }
        >
          {badge}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setCancelOpen(true)}
            disabled={controls.busy}
          >
            <Ban aria-hidden="true" />
            取消任务
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消 {run.lemma} 的任务？</AlertDialogTitle>
            <AlertDialogDescription>
              系统会重新确认任务状态并尝试取消。已有执行历史和内容版本不会删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留任务</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={controls.busy}
              onClick={() => {
                setCancelOpen(false)
                controls.onCancel(run.runId)
              }}
            >
              取消任务
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function BatchDiagnostics({ batch }: { batch: GenerationTaskBatchDto }) {
  return (
    <Collapsible className="border-t pt-3">
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="w-full justify-between" />}
      >
        批次诊断摘要
        <ChevronDown
          aria-hidden="true"
          className="transition-transform duration-(--duration-normal) ease-(--ease-out) in-aria-expanded:rotate-180 motion-reduce:transition-none"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-4 pt-3 text-xs">
          <dl className="space-y-3">
            {[
              ['批次标识', batch.id],
              ['方案协议', batch.snapshot.approvedSchemeSchemaVersion],
              ['方案 Hash', batch.schemeHash],
              ['选词快照', batch.snapshot.selectionSnapshotId],
              ['模型选择 Hash', batch.snapshot.modelSelectionHash],
              ['助手配置 Hash', batch.snapshot.agentConfigurationHash ?? '未记录'],
              ['助手定义版本', batch.snapshot.agentDefinitionVersion ?? '未记录'],
              ['学习用途', batch.snapshot.purposeNames.join('、') || '未记录'],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="wrap-anywhere font-mono">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground">全部执行记录的调用汇总（含人工重试）</p>
          <TaskCallSummary calls={[...batch.runs, ...batch.retries].flatMap((run) => run.calls)} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Sheet body and pinned pagination. Exported for non-portal rendering tests. */
export function BatchTaskDetails({
  batch,
  query,
  feedback,
  submittedRunIds,
  onRefresh,
  isRefreshing,
  ...controls
}: TaskControls & {
  batch: GenerationTaskBatchDto
  query: TaskCenterQuery
  feedback?: ReactNode
  submittedRunIds?: readonly string[]
  onRefresh?: () => void
  isRefreshing?: boolean
}) {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [diagnosticRunId, setDiagnosticRunId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [repeatScope, setRepeatScope] = useState('pageFailed')
  const [repeatOpen, setRepeatOpen] = useState(false)
  useReportDialog(repeatOpen, controls.onDialogChange)
  const [modelVersionId, setModelVersionId] = useState('original')
  const [note, setNote] = useState('')
  const scope = `${query.view}:${query.q}:${query.runStatus}:${query.runGrade}:${query.retryScope}:${query.runPage}:${submittedRunIds?.join(',') ?? ''}`
  const [previousScope, setPreviousScope] = useState(scope)
  const tableScrollRef = useRef<HTMLDivElement>(null)
  const recordScrollRef = useRef<HTMLElement>(null)
  const repeatTriggerRef = useRef<HTMLButtonElement>(null)
  const repeatDialogRef = useRef<HTMLDivElement>(null)
  // Keep the tab indicator mounted while retaining the previous per-view reset boundary.
  if (previousScope !== scope) {
    setPreviousScope(scope)
    setDiagnosticRunId(null)
    setSelectedRunId(null)
    setSelectedIds([])
    setRepeatOpen(false)
    setRepeatScope('pageFailed')
    setModelVersionId('original')
    setNote('')
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new result scope resets scroll before deep-link focus
  useEffect(() => {
    tableScrollRef.current?.scrollTo({ top: 0 })
    recordScrollRef.current?.scrollTo({ top: 0 })
  }, [scope])
  const scopedRunIds =
    query.view === 'retries' && query.retryScope === 'latest'
      ? (submittedRunIds ?? EMPTY_RUN_IDS)
      : undefined
  const list = taskRunList(batch, query, scopedRunIds)
  const selectable = controls.canWrite
  const selectedRuns = list.items.filter(
    (run) => selectedIds.includes(run.runId) && list.regenerableIds.has(run.runId),
  )
  const allRuns = [...batch.runs, ...batch.retries]
  const allFailed = allRuns.filter(
    (run) => run.status === 'failed' && list.regenerableIds.has(run.runId),
  )
  const pageFailed = list.items.filter(
    (run) => run.status === 'failed' && list.regenerableIds.has(run.runId),
  )
  const repeatRuns =
    repeatScope === 'selected' ? selectedRuns : repeatScope === 'allFailed' ? allFailed : pageFailed
  const selectedRun = list.items.find((run) => run.runId === selectedRunId) ?? list.items[0]
  const diagnosticRun =
    allRuns.find(
      (run) =>
        run.runId === diagnosticRunId &&
        run.wordId === selectedRun?.wordId &&
        (run.themeId ?? run.purposeName) === (selectedRun.themeId ?? selectedRun.purposeName),
    ) ?? selectedRun
  const history = diagnosticRun
    ? allRuns
        .filter(
          (run) =>
            run.wordId === diagnosticRun.wordId &&
            (run.themeId ?? run.purposeName) ===
              (diagnosticRun.themeId ?? diagnosticRun.purposeName),
        )
        .sort(
          (a, b) =>
            Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.runId.localeCompare(a.runId),
        )
    : []
  function modelName(model: GenerationTaskRunDto['model'] | GenerationTaskBatchDto['model']) {
    return (
      controls.models?.find((item) => item.modelVersionId === model?.modelVersionId)
        ?.modelDisplayName ??
      (model?.model || '未记录')
    )
  }
  function openRecord(runId: string) {
    setSelectedRunId(runId)
    setDiagnosticRunId(runId)
    recordScrollRef.current?.scrollTo({ top: 0 })
  }
  const selectedModel = controls.models?.find((model) => model.modelVersionId === modelVersionId)
  const changedModel =
    selectedModel &&
    repeatRuns.some((run) => run.model?.modelVersionId !== selectedModel.modelVersionId)
  const trimmedNote = note.trim()
  const noteError = note.length > 500 ? '补充说明不能超过 500 字' : null
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (
      !id.startsWith('run-') ||
      !taskRunList(batch, query, scopedRunIds).items.some((run) => id === `run-${run.runId}`)
    )
      return
    const runId = id.slice(4)
    setSelectedRunId(runId)
    setDiagnosticRunId(runId)
    const row = document.getElementById(id)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [batch, query, scopedRunIds])
  const countQuery = { ...query, q: '', runStatus: 'all' as const, runGrade: 'all' as const }
  const attentionCount = taskRunList(batch, { ...countQuery, view: 'attention' }).total
  const allCount = taskRunList(batch, { ...countQuery, view: 'all' }).total
  const retryCount = taskRunList(batch, { ...countQuery, view: 'retries' }).total
  const historyCount = taskRunList(batch, { ...countQuery, view: 'history' }).total
  const multiPurpose = batch.purposeNames.length > 1
  const viewTabs = usePendingTabs(query.view === 'content' ? 'all' : query.view)
  const activeView = viewTabs.tab
  const missingSubmission =
    query.view === 'retries' && query.retryScope === 'latest' && !submittedRunIds?.length
  const runStatusOptions = [
    ...(query.view !== 'attention' || query.runStatus === 'attention'
      ? [{ value: 'attention', label: '异常与取消' }]
      : []),
    ...Object.entries(taskRunLabels)
      .filter(([status]) => query.view !== 'attention' || ['failed', 'cancelled'].includes(status))
      .map(([value, label]) => ({ value, label })),
  ]
  const filterReset = {
    q: '',
    runStatus: 'all' as const,
    runGrade: 'all' as const,
    retryScope: 'all' as const,
    runPage: 1,
  }
  function openRepeat() {
    setRepeatScope(
      selectedRuns.length ? 'selected' : pageFailed.length ? 'pageFailed' : 'allFailed',
    )
    setNote('')
    setModelVersionId('original')
    setRepeatOpen(true)
  }

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-slot="task-details-workspace"
    >
      <Tabs
        value={activeView}
        className="min-h-0 min-w-0 flex-1 gap-3 overflow-hidden px-4 pt-1 pb-3"
        data-slot="task-details-scroll"
      >
        {feedback && <div className="shrink-0">{feedback}</div>}
        <div className="shrink-0 max-w-full overflow-x-auto border-b">
          <TabsList
            variant="line"
            motion="slide"
            className="gap-4 px-0"
            aria-label={`${batch.schemeName}的任务视图`}
            activateOnFocus={false}
          >
            {(
              [
                ['all', '全部词条', allCount],
                ['attention', '异常记录', attentionCount],
                ['retries', '重试记录', retryCount],
                ['history', '全部执行记录', historyCount],
              ] as const
            ).map(([view, label, count]) => (
              <TabsTrigger
                key={view}
                value={view}
                nativeButton={false}
                render={
                  <Link
                    scroll={false}
                    prefetch={false}
                    href={taskCenterHref(query, { ...filterReset, view })}
                    onClick={viewTabs.linkClick(
                      view,
                      taskCenterHref(query, { ...filterReset, view }),
                    )}
                  />
                }
              >
                {label}
                <span className="tabular-nums">{count}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="flex min-w-0 shrink-0 flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <FilterForm
            action="/dashboard/tasks"
            aria-label="筛选本批执行记录"
            resetParams={['runPage']}
            key={`${query.q}:${query.runStatus}:${query.runGrade}:${query.retryScope}`}
          >
            {Object.entries({
              tab: 'text',
              batch: batch.id,
              page: query.page,
              view: query.view,
              search: query.search,
              status: query.status,
              runStatus: query.runStatus,
              runGrade: query.runGrade,
              retryScope: query.retryScope,
            }).map(([name, value]) => (
              <input key={name} type="hidden" data-filter-scope name={name} value={value} />
            ))}
            <Field className="min-w-0 w-full md:w-48">
              <FieldLabel htmlFor={`search-${batch.id}`} className="sr-only">
                单词
              </FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <Search aria-hidden="true" />
                </InputGroupAddon>
                <InputGroupInput
                  id={`search-${batch.id}`}
                  aria-label="搜索本批单词"
                  name="q"
                  defaultValue={query.q}
                  maxLength={MAX_WORD_SEARCH_LENGTH}
                  placeholder="搜索单词，多个用逗号分隔"
                />
              </InputGroup>
            </Field>
            <FilterSelect
              name="runStatus"
              hideLabel
              value={query.runStatus}
              allValue="all"
              allLabel="全部状态"
              ariaLabel="执行状态"
              className="w-full md:w-36"
              options={runStatusOptions}
              resetParams={['runPage']}
            />
            <FilterSelect
              name="runGrade"
              hideLabel
              value={query.runGrade}
              allValue="all"
              allLabel={taskRunGradeLabels.all}
              ariaLabel="内容质量等级"
              className="w-full md:w-40"
              options={(['low', 'A', 'B', 'C', 'D', 'F', 'ungraded'] as const).map((value) => ({
                value,
                label: taskRunGradeLabels[value],
              }))}
              resetParams={['runPage']}
            />
            {query.view === 'retries' && (
              <Field className="min-w-0 w-full md:w-36">
                <FieldLabel htmlFor={`retry-scope-${batch.id}`} className="sr-only">
                  重试范围
                </FieldLabel>
                <Select
                  value={query.retryScope}
                  items={[
                    { value: 'all', label: '全部重试' },
                    { value: 'latest', label: '本次提交' },
                  ]}
                  onValueChange={(value) => {
                    if (value !== 'all' && value !== 'latest') return
                    viewTabs.navigate(taskCenterHref(query, { retryScope: value, runPage: 1 }))
                  }}
                >
                  <SelectTrigger
                    id={`retry-scope-${batch.id}`}
                    className="w-full"
                    aria-label="重试范围"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部重试</SelectItem>
                      <SelectItem value="latest" disabled={!submittedRunIds?.length}>
                        本次提交
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )}
          </FilterForm>
          <div
            className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2"
            data-slot="task-details-actions"
          >
            <BulkSelectionActions
              count={selectedRuns.length}
              unit="条记录"
              onClear={() => setSelectedIds([])}
            >
              {null}
            </BulkSelectionActions>
            {onRefresh && (
              <LoadingButton
                variant="outline"
                loading={Boolean(isRefreshing)}
                disabled={controls.busy || isRefreshing}
                onClick={onRefresh}
                loadingLabel="正在刷新执行记录…"
              >
                <RefreshCw aria-hidden="true" data-icon="inline-start" />
                刷新
              </LoadingButton>
            )}
            {selectable && (
              <Button
                ref={repeatTriggerRef}
                type="button"
                disabled={controls.busy || (!selectedRuns.length && !allFailed.length)}
                onClick={openRepeat}
              >
                <RotateCcw aria-hidden="true" data-icon="inline-start" />
                {selectedRuns.length
                  ? `重新生成所选（${selectedRuns.length}）`
                  : `重试失败项（${pageFailed.length || allFailed.length}）`}
              </Button>
            )}
          </div>
        </div>
        <FilterChips
          className="shrink-0"
          resetHref={taskCenterHref(query, filterReset)}
          searchParams={Object.fromEntries(
            new URLSearchParams(taskCenterHref(query).split('?')[1]),
          )}
          resetParams={['runPage']}
          filters={[
            { name: 'q', value: query.q, label: `单词：${query.q}` },
            {
              name: 'runStatus',
              value: query.runStatus,
              defaultValue: 'all',
              label: `执行状态：${query.runStatus === 'attention' ? '异常与取消' : (taskRunLabels[query.runStatus as keyof typeof taskRunLabels] ?? '全部状态')}`,
            },
            {
              name: 'runGrade',
              value: query.runGrade,
              defaultValue: 'all',
              label: `内容质量等级：${taskRunGradeLabels[query.runGrade]}`,
            },
            ...(query.view === 'retries'
              ? [
                  {
                    name: 'retryScope',
                    value: query.retryScope,
                    defaultValue: 'all',
                    label: '重试范围：本次提交',
                  },
                ]
              : []),
          ]}
        />
        <TabsContent
          key={`${scope}:${list.page}`}
          value={activeView}
          motion="slide"
          {...pendingPanelProps(
            viewTabs.pending,
            'grid min-h-0 min-w-0 flex-1 grid-rows-2 gap-4 overflow-hidden md:grid-cols-2 md:grid-rows-1',
          )}
          data-slot="task-details-cards"
        >
          <div
            ref={tableScrollRef}
            data-slot="task-details-table"
            className="min-h-0 min-w-0 overflow-auto overscroll-contain rounded-lg border bg-card [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&_[data-slot=table-container]]:[scrollbar-width:none] [&_[data-slot=table-container]::-webkit-scrollbar]:hidden"
          >
            <Table className={multiPurpose ? 'min-w-5xl table-fixed' : 'min-w-4xl table-fixed'}>
              <WordTaskTableHeader
                multiPurpose={multiPurpose}
                selection={
                  selectable ? (
                    <Checkbox
                      aria-label="选择本页可重新生成的词条"
                      checked={
                        list.items.some((run) => list.regenerableIds.has(run.runId)) &&
                        list.items
                          .filter((run) => list.regenerableIds.has(run.runId))
                          .every((run) =>
                            selectedRuns.some((selected) => selected.runId === run.runId),
                          )
                      }
                      indeterminate={
                        selectedRuns.length > 0 &&
                        selectedRuns.length <
                          list.items.filter((run) => list.regenerableIds.has(run.runId)).length
                      }
                      disabled={
                        controls.busy ||
                        !list.items.some((run) => list.regenerableIds.has(run.runId))
                      }
                      onCheckedChange={(checked) =>
                        setSelectedIds(
                          checked
                            ? list.items
                                .filter((run) => list.regenerableIds.has(run.runId))
                                .map((run) => run.runId)
                            : [],
                        )
                      }
                    />
                  ) : undefined
                }
              />
              <TableBody>
                {list.items.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={6 + Number(multiPurpose) + Number(selectable)}
                      className="h-64 whitespace-normal"
                    >
                      <Empty>
                        <EmptyHeader>
                          <EmptyTitle>
                            {query.q || query.runStatus !== 'all'
                              ? '没有匹配的执行记录'
                              : query.view === 'attention'
                                ? '当前没有待处理异常'
                                : missingSubmission
                                  ? '暂无本次提交记录'
                                  : '当前没有执行记录'}
                          </EmptyTitle>
                          <EmptyDescription>
                            {missingSubmission
                              ? '将重试范围切换为“全部重试”，查看该批次的重试历史。'
                              : '调整筛选条件或切换任务视图，查看本批其他执行。'}
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    </TableCell>
                  </TableRow>
                ) : null}
                {list.items.map((run) => (
                  <TableRow
                    key={run.runId}
                    id={`run-${run.runId}`}
                    tabIndex={0}
                    data-state={selectedRun?.runId === run.runId ? 'selected' : undefined}
                    aria-current={selectedRun?.runId === run.runId ? true : undefined}
                    aria-controls={`execution-record-${batch.id}`}
                    onKeyDown={(event) => {
                      if (
                        event.target === event.currentTarget &&
                        (event.key === 'Enter' || event.key === ' ')
                      ) {
                        event.preventDefault()
                        openRecord(run.runId)
                      }
                    }}
                    onClick={(event) => {
                      if (
                        event.target instanceof Element &&
                        event.currentTarget.contains(event.target) &&
                        !event.target.closest('button, a, input, [role="checkbox"]')
                      )
                        openRecord(run.runId)
                    }}
                    className="focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    {selectable ? (
                      <TableCell>
                        <Checkbox
                          aria-label={`选择 ${run.lemma}`}
                          checked={selectedIds.includes(run.runId)}
                          disabled={
                            controls.busy ||
                            !list.regenerableIds.has(run.runId) ||
                            (!selectedIds.includes(run.runId) && selectedIds.length >= 20)
                          }
                          onCheckedChange={(checked) =>
                            setSelectedIds((current) =>
                              checked === true
                                ? [...current, run.runId]
                                : current.filter((id) => id !== run.runId),
                            )
                          }
                        />
                      </TableCell>
                    ) : null}
                    <WordTaskTableCells
                      inDetails
                      task={{
                        ...run,
                        failureReason:
                          run.status === 'failed'
                            ? (run.failureReasons[0] ?? taskRunError(run))
                            : null,
                        durationMs:
                          run.startedAt && run.completedAt
                            ? Math.max(0, Date.parse(run.completedAt) - Date.parse(run.startedAt))
                            : null,
                      }}
                      multiPurpose={multiPurpose}
                      status={<TaskRunStatus run={run} controls={controls} />}
                      attempt={
                        run.attemptKind === 'regenerate'
                          ? '重新生成'
                          : run.retryOfRunId
                            ? '重试'
                            : '首次'
                      }
                    />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <section
            ref={recordScrollRef}
            id={`execution-record-${batch.id}`}
            aria-label="执行记录"
            data-slot="task-execution-card"
            className="min-h-0 min-w-0 overflow-y-auto overscroll-contain rounded-lg border bg-card p-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {diagnosticRun && (
              <TaskExecutionRecord
                run={diagnosticRun}
                history={history}
                schemeModel={batch.model}
                modelName={modelName}
                canViewTechnicalDetails={controls.canViewTechnicalDetails}
                canReadAudit={controls.canReadAudit}
                onSelect={setDiagnosticRunId}
              >
                {controls.canViewTechnicalDetails && (
                  <>
                    <RunDiagnostics run={diagnosticRun} />
                    <BatchDiagnostics batch={batch} />
                  </>
                )}
              </TaskExecutionRecord>
            )}
          </section>
        </TabsContent>
      </Tabs>
      <SheetActions className="block" data-slot="task-details-pagination">
        <PaginationBar
          page={list.page}
          pageSize={TASK_RUN_PAGE_SIZE}
          total={list.total}
          searchParams={{}}
          label="执行记录分页"
          unit="条"
          scroll={false}
          hrefForPage={(runPage) => taskCenterHref(query, { runPage })}
        />
      </SheetActions>
      <Dialog open={repeatOpen} onOpenChange={setRepeatOpen}>
        <DialogContent
          ref={repeatDialogRef}
          layer="nested"
          initialFocus={repeatDialogRef}
          finalFocus={() => {
            const trigger = repeatTriggerRef.current
            return trigger?.isConnected && !trigger.disabled
              ? trigger
              : document.querySelector<HTMLElement>(
                  '[data-slot="task-details-scroll"] [role="tab"][aria-selected="true"]',
                )
          }}
          className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        >
          <DialogHeader className="shrink-0 border-b px-6 py-5 pr-12">
            <DialogTitle>重试 / 重新生成</DialogTitle>
            <DialogDescription className="sr-only">任务范围、模型与补充说明</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto px-6 py-5">
            <div className="space-y-5">
              <Field>
                <FieldLabel htmlFor={`repeat-scope-${batch.id}`}>处理范围</FieldLabel>
                <Select
                  value={repeatScope}
                  onValueChange={(value) => setRepeatScope(value ?? 'pageFailed')}
                  items={[
                    { value: 'pageFailed', label: `本页失败项（${pageFailed.length}）` },
                    { value: 'selected', label: `所选记录（${selectedRuns.length}）` },
                    { value: 'allFailed', label: `本批全部失败项（${allFailed.length}）` },
                  ]}
                >
                  <SelectTrigger id={`repeat-scope-${batch.id}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="pageFailed">本页失败项（{pageFailed.length}）</SelectItem>
                      <SelectItem value="selected" disabled={!selectedRuns.length}>
                        所选记录（{selectedRuns.length}）
                      </SelectItem>
                      <SelectItem value="allFailed">
                        本批全部失败项（{allFailed.length}）
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {repeatScope === 'allFailed'
                    ? '包含本批其他页的失败项，不受当前搜索条件影响。'
                    : '已有内容和执行记录保留。'}
                </p>
                <p
                  lang="en"
                  className="ctxa-type-word max-h-32 overflow-y-auto text-sm wrap-anywhere"
                >
                  {repeatRuns.map((run) => run.lemma).join(', ') || '此范围内没有可提交的记录'}
                </p>
              </Field>
              <p className="text-sm text-muted-foreground">原定模型：{modelName(batch.model)}</p>
              <Field>
                <FieldLabel htmlFor={`repeat-model-${batch.id}`}>本次模型</FieldLabel>
                <Select
                  items={[
                    { value: 'original', label: '沿用各记录的模型' },
                    ...(controls.models ?? []).map((model) => ({
                      value: model.modelVersionId,
                      label: contentModelOptionLabel(model),
                    })),
                  ]}
                  value={modelVersionId}
                  onValueChange={(value) => setModelVersionId(value ?? 'original')}
                >
                  <SelectTrigger id={`repeat-model-${batch.id}`} className="w-full">
                    <SelectValue>
                      {selectedModel?.subscriptionVendor ? (
                        <ContentModelLabel
                          vendor={selectedModel.subscriptionVendor}
                          label={contentModelOptionLabel(selectedModel)}
                        />
                      ) : undefined}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="w-max max-w-[calc(100vw-2rem)] sm:max-w-md">
                    <SelectGroup>
                      <SelectItem value="original">沿用各记录的模型</SelectItem>
                      {controls.models?.map((model) => (
                        <SelectItem
                          key={model.modelVersionId}
                          value={model.modelVersionId}
                          title={contentModelOptionLabel(model)}
                        >
                          <ContentModelLabel
                            vendor={model.subscriptionVendor}
                            label={contentModelOptionLabel(model)}
                          />
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {changedModel ? (
                  <p className="text-xs text-muted-foreground">
                    本次模型与原记录不同；原方案和历史执行保持不变。
                  </p>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor={`regenerate-note-${batch.id}`}>补充说明（可选）</FieldLabel>
                <Textarea
                  id={`regenerate-note-${batch.id}`}
                  value={note}
                  rows={4}
                  maxLength={500}
                  placeholder="例如：检查每道题的语境字数，满足原方案的长度要求"
                  aria-invalid={noteError ? true : undefined}
                  onChange={(event) => setNote(event.target.value)}
                />
                <FieldError>{noteError}</FieldError>
                <p className="text-xs text-muted-foreground">
                  留空按原要求再次生成；填写后在原方案内细化内容。
                </p>
              </Field>
            </div>
          </div>
          <DialogFooter className="mx-0 mb-0 shrink-0 px-6">
            <DialogClose render={<Button variant="outline" disabled={controls.busy} />}>
              取消
            </DialogClose>
            <LoadingButton
              loading={controls.busy}
              loadingLabel="正在提交"
              disabled={Boolean(noteError) || !repeatRuns.length}
              onClick={() => {
                controls.onRepeat(
                  repeatRuns.map((run) => run.runId),
                  trimmedNote,
                  modelVersionId === 'original' ? undefined : modelVersionId,
                )
                setRepeatOpen(false)
                setSelectedIds([])
                setNote('')
              }}
            >
              提交生成（{repeatRuns.length}）
            </LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
