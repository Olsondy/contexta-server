'use client'

import { RefreshCw, Search } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ContentScopeCell } from '@/components/content-scope-cell'
import { FilterForm } from '@/components/filter-form'
import { PaginationBar } from '@/components/pagination-bar'
import { pendingPanelProps, usePendingTabs } from '@/components/pending-navigation'
import { TaskRevisionBadge, TaskStatusBadge } from '@/components/status-badges'
import { TaskDetailsLoading } from '@/components/task-details-loading'
import { audioElapsed } from '@/components/tts-audio-status'
import { TtsJobItemList } from '@/components/tts-job-list'
import { Empty, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatExactDateTime } from '@/lib/format'
import { contentScopeText, uniqueContentScopes } from '@/modules/content/content-scope-presentation'
import {
  type TaskCenterQuery,
  taskCenterHref,
} from '@/modules/content/generation/task-center-presentation'
import { ttsBatchOperation, ttsBatchTitle } from '@/modules/content/tts/batch-presentation'
import type {
  ActiveTtsExecutionPreview,
  TtsJobDetail,
  TtsJobListItem,
  TtsJobStatus,
} from '@/modules/content/tts/contracts'
import { ttsJobProviderName } from '@/modules/content/tts/provider-presentation'
import { audioLatestActivity } from '@/modules/content/tts/task-presentation'
import { MAX_WORD_SEARCH_LENGTH } from '@/modules/content/word-rules'

/** A word's current state: failed audio means it needs handling, as on the main list. */
const wordStates: Record<
  TtsJobStatus,
  {
    status: 'queued' | 'running' | 'succeeded' | 'partially_succeeded' | 'cancelled'
    label: string
  }
> = {
  pending: { status: 'queued', label: '排队中' },
  running: { status: 'running', label: '生成中' },
  succeeded: { status: 'succeeded', label: '已生成' },
  failed: { status: 'partially_succeeded', label: '需处理' },
  cancelled: { status: 'cancelled', label: '已取消' },
}

/**
 * One bulk audio operation (#273): its words on the left, the chosen word's executions on the
 * right. Like the text batch drawer, the header names the batch and the tabs carry the counts.
 */
export function TtsBatchSheet({
  open,
  loading = false,
  onClose,
  finalFocus,
  query,
  batch,
  versions,
  selected,
  canRetry,
  execution,
  showTechnical,
  retrying,
  onRetry,
  refreshing,
  onRefresh,
}: {
  open: boolean
  /** Opened from a row whose words are still being read. */
  loading?: boolean
  onClose: () => void
  finalFocus: () => HTMLElement | null
  query: TaskCenterQuery
  batch: TtsJobListItem | null
  versions: { items: TtsJobListItem[]; total: number; page: number; pageSize: number }
  selected: TtsJobDetail | null
  canRetry: boolean
  execution: ActiveTtsExecutionPreview
  showTechnical: boolean
  retrying: boolean
  onRetry: (rows: TtsJobListItem[]) => void
  refreshing: boolean
  onRefresh: () => void
}) {
  const summary = batch?.batch
  const viewTabs = usePendingTabs(query.ttsBatchView)
  const provider = batch ? ttsJobProviderName(batch) : ''
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <SheetContent
        className="gap-0 overflow-hidden min-h-0 min-w-0 data-[side=right]:w-full xl:data-[side=right]:w-[80vw]"
        finalFocus={finalFocus}
      >
        <SheetHeader className="gap-2 border-b pb-3">
          <SheetTitle className="pr-8 wrap-anywhere">
            {summary ? ttsBatchTitle(summary) : '无法打开批量音频任务'}
          </SheetTitle>
          {batch && summary ? (
            <>
              {/* Several purpose and theme pairs stay on one line; the full list is on hover. */}
              <SheetDescription
                className="mt-1 truncate text-xs"
                title={contentScopeText(summary.scopes)}
              >
                {contentScopeText(summary.scopes)}
              </SheetDescription>
              <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-xs">
                <div className="flex min-w-0 flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">操作</dt>
                  <dd className="min-w-0 wrap-anywhere tabular-nums">
                    {ttsBatchOperation(summary)}
                  </dd>
                </div>
                <div className="flex flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">提交时间</dt>
                  <dd className="tabular-nums">
                    <time dateTime={new Date(batch.createdAt).toISOString()}>
                      {formatExactDateTime(batch.createdAt)}
                    </time>
                  </dd>
                </div>
                <div className="flex min-w-0 flex-wrap gap-x-2">
                  <dt className="text-muted-foreground">语音服务</dt>
                  <dd className="min-w-0 wrap-anywhere">
                    {summary.retryCount > 0 && batch.execution ? `最近 ${provider}` : provider}
                  </dd>
                </div>
              </dl>
            </>
          ) : null}
        </SheetHeader>
        {loading ? (
          <TaskDetailsLoading />
        ) : batch && summary ? (
          <>
            <Tabs
              value={viewTabs.tab}
              className="min-h-0 min-w-0 flex-1 gap-3 overflow-hidden px-4 pt-1 pb-3"
            >
              <div className="shrink-0 max-w-full overflow-x-auto border-b">
                <TabsList
                  variant="line"
                  motion="slide"
                  className="gap-4 px-0"
                  aria-label="批次中的词条"
                  activateOnFocus={false}
                >
                  {(
                    [
                      ['all', '全部词条', summary.wordCounts.total],
                      ['attention', '需处理', summary.wordCounts.failed],
                    ] as const
                  ).map(([view, label, count]) => {
                    const href = taskCenterHref(query, {
                      ttsBatchView: view,
                      ttsBatchPage: 1,
                      ttsJob: undefined,
                    })
                    return (
                      <TabsTrigger
                        key={view}
                        value={view}
                        nativeButton={false}
                        render={
                          <Link
                            scroll={false}
                            prefetch={false}
                            href={href}
                            onClick={viewTabs.linkClick(view, href)}
                          />
                        }
                      >
                        {label}
                        <span className="tabular-nums">{count}</span>
                      </TabsTrigger>
                    )
                  })}
                </TabsList>
              </div>
              <div className="flex min-w-0 shrink-0 flex-wrap items-end justify-between gap-x-8 gap-y-3">
                <FilterForm
                  aria-label="搜索批次中的词条"
                  action="/dashboard/tasks"
                  resetParams={['ttsBatchPage', 'ttsJob', 'ttsRevision', 'ttsAttempt']}
                  key={query.ttsBatchSearch}
                >
                  <Field className="min-w-0 w-full md:w-64">
                    <FieldLabel htmlFor="audio-batch-search" className="sr-only">
                      单词
                    </FieldLabel>
                    <InputGroup>
                      <InputGroupAddon align="inline-start">
                        <Search aria-hidden="true" />
                      </InputGroupAddon>
                      <InputGroupInput
                        id="audio-batch-search"
                        name="ttsBatchSearch"
                        defaultValue={query.ttsBatchSearch}
                        placeholder="搜索单词，多个用逗号分隔"
                        maxLength={MAX_WORD_SEARCH_LENGTH}
                      />
                    </InputGroup>
                  </Field>
                </FilterForm>
                <div className="flex flex-wrap items-center gap-2">
                  <LoadingButton
                    variant="outline"
                    loading={refreshing}
                    disabled={refreshing}
                    loadingLabel="正在刷新音频任务…"
                    onClick={onRefresh}
                  >
                    <RefreshCw aria-hidden="true" data-icon="inline-start" />
                    刷新
                  </LoadingButton>
                  {canRetry && summary.wordCounts.failed > 0 ? (
                    <LoadingButton
                      loading={retrying}
                      disabled={retrying || !batch.retryJobIds?.length}
                      loadingLabel="正在提交音频重试"
                      onClick={() => onRetry([batch])}
                    >
                      重试失败词条（{summary.wordCounts.failed}）
                    </LoadingButton>
                  ) : null}
                </div>
              </div>
              <TabsContent
                value={viewTabs.tab}
                {...pendingPanelProps(
                  viewTabs.pending,
                  'grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-2 lg:overflow-hidden',
                )}
              >
                <div className="min-h-0 overflow-auto rounded-lg border bg-card [scrollbar-width:none]">
                  <BatchWordTable
                    query={query}
                    versions={versions.items}
                    selectedRevisionId={
                      selected?.job.taskRevisionId ?? selected?.job.taskWordId ?? null
                    }
                    multiPurpose={uniqueContentScopes(summary.scopes).length > 1}
                  />
                </div>
                <div
                  id="audio-batch-record"
                  className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card"
                >
                  {selected ? (
                    <TtsJobItemList
                      key={`${selected.job.taskKey ?? selected.job.id}:${query.ttsAttempt ?? 'latest'}`}
                      focusAttemptId={query.ttsAttempt}
                      detail={selected}
                      canRetry={canRetry}
                      execution={execution}
                      showTechnical={showTechnical}
                    />
                  ) : (
                    <Empty>
                      <EmptyTitle>没有词条</EmptyTitle>
                    </Empty>
                  )}
                </div>
              </TabsContent>
            </Tabs>
            <div className="shrink-0 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <PaginationBar
                page={versions.page}
                total={versions.total}
                pageSize={versions.pageSize}
                unit="个词条"
                label="批次词条分页"
                scroll={false}
                hrefForPage={(ttsBatchPage) =>
                  taskCenterHref(query, { ttsBatchPage, ttsJob: undefined })
                }
              />
            </div>
          </>
        ) : (
          <Empty>
            <EmptyTitle>未找到该批量音频任务</EmptyTitle>
            <EmptyDescription>关闭后可重新选择任务。</EmptyDescription>
          </Empty>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** A word's failing audio, named the way its execution records name items. */
function wordFailure(row: TtsJobListItem): string | null {
  const failure = row.currentFailure
  if (!failure) return row.status === 'failed' ? (row.failureReason ?? null) : null
  const message = failure.message ?? '生成失败'
  if (row.itemCount <= 1) return message
  const name = row.failedCount > 1 ? `${failure.label} 等 ${row.failedCount} 项` : failure.label
  return `${name}：${message}`
}

function BatchWordTable({
  query,
  versions,
  selectedRevisionId,
  multiPurpose,
}: {
  query: TaskCenterQuery
  versions: TtsJobListItem[]
  selectedRevisionId: string | null
  multiPurpose: boolean
}) {
  const router = useRouter()
  const open = (row: TtsJobListItem) =>
    router.replace(
      taskCenterHref(query, {
        ttsJob: row.id,
        ttsRevision: row.taskRevisionId ?? row.taskWordId ?? undefined,
      }),
      { scroll: false },
    )
  return (
    <Table className="min-w-md table-fixed">
      <colgroup>
        <col className={multiPurpose ? 'w-[32%]' : 'w-[38%]'} />
        {multiPurpose ? <col className="w-[18%]" /> : null}
        <col />
        <col className="w-[16%]" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>词条</TableHead>
          {multiPurpose ? <TableHead>用途 · 主题</TableHead> : null}
          <TableHead>状态</TableHead>
          <TableHead>耗时</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {versions.length === 0 ? (
          <TableRow className="hover:bg-transparent">
            <TableCell
              colSpan={multiPurpose ? 4 : 3}
              className="h-40 text-center text-muted-foreground"
            >
              没有符合条件的词条
            </TableCell>
          </TableRow>
        ) : null}
        {versions.map((row) => {
          const word = row.words[0]
          const current = (row.taskRevisionId ?? row.taskWordId) === selectedRevisionId
          const state = wordStates[row.status]
          const activity = audioLatestActivity(row)
          const failure = wordFailure(row)
          const executions = row.attemptCount ?? row.attempts?.length ?? 1
          return (
            <TableRow
              key={row.taskKey ?? row.id}
              tabIndex={0}
              data-state={current ? 'selected' : undefined}
              aria-current={current ? true : undefined}
              aria-controls="audio-batch-record"
              onKeyDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  (event.key === 'Enter' || event.key === ' ')
                ) {
                  event.preventDefault()
                  open(row)
                }
              }}
              onClick={(event) => {
                if (
                  event.target instanceof Element &&
                  event.currentTarget.contains(event.target) &&
                  !event.target.closest('button, a')
                )
                  open(row)
              }}
              className="cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <TableCell className="whitespace-normal">
                {word ? (
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="inline-flex max-w-full flex-wrap items-center gap-2">
                      <Link
                        href={`/dashboard/words/${word.wordId}${word.revisionId ? `?revision=${word.revisionId}` : ''}`}
                        className="ctxa-type-word min-w-0 font-medium wrap-break-word underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-ring"
                        lang="en"
                      >
                        {word.lemma}
                      </Link>
                      {word.revisionNumber ? (
                        <TaskRevisionBadge
                          status={word.revisionStatus}
                          revisionNumber={word.revisionNumber}
                        />
                      ) : null}
                    </span>
                    {executions > 1 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        含 {executions} 次执行
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              {multiPurpose ? (
                <TableCell className="whitespace-normal">
                  <ContentScopeCell scopes={word ? [word] : []} />
                </TableCell>
              ) : null}
              <TableCell className="whitespace-normal">
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <TaskStatusBadge status={state.status} label={state.label} />
                    <span
                      className={
                        row.failedCount > 0
                          ? 'text-xs font-medium text-destructive tabular-nums'
                          : 'text-xs text-muted-foreground tabular-nums'
                      }
                    >
                      {row.succeededCount} / {row.itemCount}
                    </span>
                  </span>
                  {failure ? (
                    <span className="line-clamp-2 text-xs text-destructive wrap-anywhere">
                      {failure}
                    </span>
                  ) : null}
                </span>
              </TableCell>
              <TableCell className="text-xs text-muted-foreground tabular-nums">
                {audioElapsed(
                  activity.latest.startedAt,
                  activity.latest.completedAt,
                  activity.active,
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
