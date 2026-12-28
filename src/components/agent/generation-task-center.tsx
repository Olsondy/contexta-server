'use client'

import { RefreshCw, Search, Sparkles } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type MouseEvent, useOptimistic, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  cancelProductionRunAction,
  continueStoppedRunsAction,
  pauseGenerationBatchAction,
  repeatGenerationRunsAction,
  type TaskActionState,
} from '@/app/dashboard/(protected)/tasks/actions'
import { createManualTtsJobAction, retryFailedTtsJobsAction } from '@/app/dashboard/actions/tts'
import { ActionGroup } from '@/components/action-group'
import { BatchTaskDetails, BatchTaskList } from '@/components/agent/batch-task-list'
import { BatchRunControls, RepetitionStopStatus } from '@/components/agent/repetition-stop-notice'
import {
  TaskOperationFeedback,
  type TaskOperationResult,
} from '@/components/agent/task-operation-feedback'
import { AuditLogLink } from '@/components/audit-log-link'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { PaginationBar } from '@/components/pagination-bar'
import {
  isPlainClick,
  PendingNavigationScope,
  PendingPanelSkeleton,
  PendingRegion,
  pendingPanelProps,
  usePendingTabs,
} from '@/components/pending-navigation'
import { TaskDetailsLoading } from '@/components/task-details-loading'
import { TtsBatchSheet } from '@/components/tts-batch-sheet'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import {
  TtsJobItemList,
  TtsJobList,
  ttsJobSourceLabel,
  ttsJobTriggerLabels,
} from '@/components/tts-job-list'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BadgeDot } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useRefreshWhileActive } from '@/components/use-refresh-while-active'
import { randomUuid } from '@/lib/client-uuid'
import { formatExactDateTime } from '@/lib/format'
import { contentScopeText } from '@/modules/content/content-scope-presentation'
import type { SelectableContentModel } from '@/modules/content/generation/execution-model-service'
import {
  type TaskCenterQuery,
  taskCenterHref,
} from '@/modules/content/generation/task-center-presentation'
import type {
  GenerationTaskActivity,
  GenerationTaskBatchDto,
} from '@/modules/content/generation/task-center-service'
import type {
  ActiveTtsExecutionPreview,
  TtsJobDetail,
  TtsJobListItem,
} from '@/modules/content/tts/contracts'
import { MAX_WORD_SEARCH_LENGTH } from '@/modules/content/word-rules'

/** Changing the audio list's filters closes whatever audio detail or batch was open. */
const audioFilterResetParams = [
  'audioPage',
  'ttsJob',
  'ttsRevision',
  'ttsAttempt',
  'ttsBatch',
  'ttsBatchPage',
  'ttsBatchSearch',
  'ttsBatchView',
]

/** Grouped batch tables and on-demand execution details, backed by server facts. */
export function GenerationTaskCenter({
  textLoaded = true,
  batches,
  selectedBatch,
  models = [],
  canWrite,
  canRetryAudio = false,
  canViewTechnicalDetails,
  canReadAudit = false,
  query,
  total,
  pageSize,
  ttsJobs,
  audioTotal,
  audioPageSize,
  selectedTtsJob = null,
  selectedTtsBatch = null,
  ttsBatchVersions = { items: [], total: 0, page: 1, pageSize: 20 },
  audioExecution = { mode: 'unavailable' },
  activity = { text: null, audio: null },
}: {
  /** False on the audio tab, where the page skips loading text batches. */
  textLoaded?: boolean
  batches: GenerationTaskBatchDto[]
  selectedBatch: GenerationTaskBatchDto | null
  models?: SelectableContentModel[]
  canWrite: boolean
  canRetryAudio?: boolean
  canViewTechnicalDetails: boolean
  canReadAudit?: boolean
  query: TaskCenterQuery
  total: number
  pageSize: number
  ttsJobs: TtsJobListItem[]
  audioTotal: number
  audioPageSize: number
  selectedTtsJob?: TtsJobDetail | null
  /** The open bulk audio operation (#273) and the page of its words. */
  selectedTtsBatch?: TtsJobListItem | null
  ttsBatchVersions?: { items: TtsJobListItem[]; total: number; page: number; pageSize: number }
  audioExecution?: ActiveTtsExecutionPreview
  activity?: GenerationTaskActivity
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const taskTabs = usePendingTabs<'text' | 'audio'>(
    query.batch ? 'text' : query.ttsJob || query.ttsBatch ? 'audio' : query.tab,
  )
  const [confirming, setConfirming] = useState(false)
  const [pendingRunIds, setPendingRunIds] = useState<string[]>([])
  const [result, setResult] = useState<TaskOperationResult | null>(null)
  const [lastSubmission, setLastSubmission] = useState<{
    batchId: string
    runIds: string[]
  } | null>(null)
  const [closing, startClosing] = useTransition()
  const returnFocus = useRef<HTMLAnchorElement | null>(null)
  const batchSheetRef = useRef<HTMLDivElement | null>(null)
  const pageFocus = useRef<HTMLDivElement | null>(null)
  const locked = useRef(false)
  const retryKeys = useRef(new Map<string, string>())
  // The drawer opens on the click with what the row already knows; its records follow.
  const [opening, setOpening] = useOptimistic<{
    batch: string | null
    ttsJob: string | null
    ttsRevision: string | null
    ttsBatch: string | null
  } | null>(null)
  const [, startOpening] = useTransition()
  const batchLoading = Boolean(opening?.batch) && selectedBatch?.id !== opening?.batch
  const shownBatch = batchLoading
    ? (batches.find((batch) => batch.id === opening?.batch) ?? null)
    : selectedBatch
  const audioLoading = Boolean(opening?.ttsJob) && !query.ttsJob
  const shownAudioJob = audioLoading
    ? ttsJobs.find(
        (job) =>
          job.id === opening?.ttsJob &&
          (!opening.ttsRevision || (job.taskRevisionId ?? job.taskWordId) === opening.ttsRevision),
      )
    : selectedTtsJob?.job
  const audioBatchLoading = Boolean(opening?.ttsBatch) && !query.ttsBatch
  const shownAudioBatch = audioBatchLoading
    ? (ttsJobs.find((job) => job.batch?.id === opening?.ttsBatch) ?? null)
    : selectedTtsBatch
  const sheetOpen = Boolean(query.batch || opening?.batch) && !closing
  // Inside an open batch, a word's audio shows in the batch drawer rather than its own.
  const audioSheetOpen =
    Boolean(query.ttsJob || opening?.ttsJob) && !query.ttsBatch && !opening?.ttsBatch && !closing
  const audioBatchOpen = Boolean(query.ttsBatch || opening?.ttsBatch) && !closing
  const audioReturnFocus = useRef<HTMLAnchorElement | null>(null)
  const [audioRetrying, setAudioRetrying] = useState(false)
  const audioRetryLock = useRef(false)
  const [audioRetryRows, setAudioRetryRows] = useState<TtsJobListItem[]>([])
  const audioFillRevisionIds = [
    ...new Set(
      audioRetryRows.flatMap((row) =>
        row.retryJobIds?.length === 0 && row.taskRevisionId ? [row.taskRevisionId] : [],
      ),
    ),
  ]
  const audioRetryRevisionIds = [
    ...new Set(audioRetryRows.flatMap((row) => (row.taskRevisionId ? [row.taskRevisionId] : []))),
  ]
  // A batch row retries every failed word of the batch; scoping it to listed versions would not.
  const audioRetryBatchIds = [
    ...new Set(audioRetryRows.flatMap((row) => (row.batch ? (row.retryJobIds ?? []) : []))),
  ]
  const audioRetryVersionIds = [
    ...new Set(audioRetryRows.flatMap((row) => (row.batch ? [] : (row.retryJobIds ?? [row.id])))),
  ]
  const audioRetryBatch = audioRetryRows.length === 1 ? audioRetryRows[0]?.batch : undefined
  const failedAudioJobs = ttsJobs.filter(
    (job) =>
      job.status === 'failed' &&
      !job.retryBlockedReason &&
      (job.failedCount > 0 || Boolean(job.failureReason)),
  )

  // Activity covers all tasks, including work hidden by the current filters or pagination.
  useRefreshWhileActive(
    Boolean(activity.text || activity.audio) &&
      !confirming &&
      !pending &&
      !opening &&
      audioRetryRows.length === 0,
  )

  async function retryAudio(jobIds: string[], revisionIds: string[], batchJobIds: string[] = []) {
    if (
      audioRetryLock.current ||
      (!jobIds.length && !batchJobIds.length && !audioFillRevisionIds.length)
    )
      return
    audioRetryLock.current = true
    setAudioRetrying(true)
    try {
      const succeeded: string[] = [],
        errors: string[] = []
      const chunks = [
        ...Array.from({ length: Math.ceil(jobIds.length / 20) }, (_, index) => ({
          ids: jobIds.slice(index * 20, index * 20 + 20),
          scope: revisionIds.length ? revisionIds : undefined,
        })),
        ...Array.from({ length: Math.ceil(batchJobIds.length / 20) }, (_, index) => ({
          ids: batchJobIds.slice(index * 20, index * 20 + 20),
          scope: undefined,
        })),
      ]
      for (const chunk of chunks) {
        const response = await retryFailedTtsJobsAction(chunk.ids, chunk.scope)
        if (response.error) errors.push(response.error)
        if (response.success) succeeded.push(response.success)
      }
      if (audioFillRevisionIds.length) {
        const form = new FormData()
        for (const id of audioFillRevisionIds) form.append('revisionIds', id)
        const response = await createManualTtsJobAction({}, form)
        if (response.error) errors.push(response.error)
        if (response.success) succeeded.push(response.success)
      }
      if (errors.length) toast.error([...new Set(errors)].join('；'))
      if (succeeded.length) toast.success(succeeded.join('；'))
      router.refresh()
    } catch {
      toast.error('音频重试暂时不可用，请稍后再试。')
    } finally {
      audioRetryLock.current = false
      setAudioRetrying(false)
    }
  }

  function execute(
    kind: 'cancel' | 'repeat',
    runIds: string[],
    note = '',
    modelVersionId?: string,
  ) {
    if (locked.current || pending || !selectedBatch || runIds.length === 0) return
    locked.current = true
    setPendingRunIds(runIds)
    setResult(null)
    const context = {
      batchId: selectedBatch.id,
      batchName: selectedBatch.schemeName,
      names: Object.fromEntries(
        [...selectedBatch.runs, ...selectedBatch.retries].map((run) => [run.runId, run.lemma]),
      ),
    }
    const key = `${kind}:${[...runIds].sort().join(',')}:${note}:${modelVersionId ?? ''}`
    const idempotencyKey = retryKeys.current.get(key) ?? randomUuid()
    retryKeys.current.set(key, idempotencyKey)
    startTransition(async () => {
      try {
        const first = runIds[0]
        if (!first) return
        let response: TaskActionState
        if (kind === 'cancel') response = await cancelProductionRunAction(first)
        else {
          const items: NonNullable<TaskActionState['items']> = []
          for (let offset = 0; offset < runIds.length; offset += 20) {
            const chunk = runIds.slice(offset, offset + 20)
            try {
              const part = await repeatGenerationRunsAction({
                sourceRunIds: chunk,
                ...(note ? { note } : {}),
                ...(modelVersionId ? { modelVersionId } : {}),
                idempotencyKey,
              })
              if (part.items) items.push(...part.items)
              else
                items.push(
                  ...chunk.map((sourceRunId) => ({
                    sourceRunId,
                    error: part.error ?? '未收到提交结果，请刷新后重试。',
                  })),
                )
            } catch {
              items.push(
                ...chunk.map((sourceRunId) => ({
                  sourceRunId,
                  error: '未收到提交结果，请刷新后重试相同操作。',
                })),
              )
            }
          }
          const submitted = items.filter((item) => item.runId).length
          response = {
            items,
            ...(submitted
              ? {
                  success: `已提交 ${submitted} 项生成${items.length > submitted ? `，${items.length - submitted} 项未提交` : ''}`,
                }
              : { error: '本次操作未提交，请查看各项原因。' }),
          }
        }
        if (kind === 'repeat' && response.items) {
          setLastSubmission({
            batchId: context.batchId,
            runIds: response.items.flatMap((item) => (item.runId ? [item.runId] : [])),
          })
        }
        setResult({
          ...context,
          state: response,
        })
        if (response.error) toast.error(response.error)
        else if (response.success) toast.success(response.success)
        router.refresh()
      } catch {
        setResult({
          ...context,
          state: {
            error: '未收到操作结果。请刷新查看任务状态；再次提交相同操作会沿用本次重试标识。',
          },
        })
      } finally {
        locked.current = false
        setPendingRunIds([])
      }
    })
  }

  function continueRepetition(batch: GenerationTaskBatchDto) {
    if (locked.current || pending) return
    locked.current = true
    setResult(null)
    const context = {
      batchId: batch.id,
      batchName: batch.schemeName,
      names: Object.fromEntries(
        [...batch.runs, ...batch.retries].map((run) => [run.runId, run.lemma]),
      ),
    }
    const key = `continue-repetition:${batch.id}`
    const idempotencyKey = retryKeys.current.get(key) ?? randomUuid()
    retryKeys.current.set(key, idempotencyKey)
    startTransition(async () => {
      try {
        const response = await continueStoppedRunsAction({
          batchId: context.batchId,
          idempotencyKey,
        })
        if (response.items) {
          setLastSubmission({
            batchId: context.batchId,
            runIds: response.items.flatMap((item) => (item.runId ? [item.runId] : [])),
          })
        }
        setResult({ ...context, state: response })
        if (response.error) toast.error(response.error)
        else if (response.success) toast.success(response.success)
        router.refresh()
      } catch {
        setResult({
          ...context,
          state: {
            error: '未收到操作结果。请刷新查看任务状态；再次继续生成会沿用本次标识。',
          },
        })
      } finally {
        locked.current = false
      }
    })
  }

  function pauseBatch(batch: GenerationTaskBatchDto) {
    if (locked.current || pending) return
    locked.current = true
    setResult(null)
    const context = { batchId: batch.id, batchName: batch.schemeName, names: {} }
    startTransition(async () => {
      try {
        const response = await pauseGenerationBatchAction({ batchId: context.batchId })
        // A pause is shown by the batch header's paused line, which follows the server state;
        // a lasting banner would keep saying "paused" after the runs are continued.
        if (response.error) {
          setResult({ ...context, state: response })
          toast.error(response.error)
        } else if (response.success) toast.success(`${response.statusLabel} ${response.success}`)
        router.refresh()
      } catch {
        setResult({
          ...context,
          state: { error: '未收到操作结果。请刷新查看任务状态。' },
        })
      } finally {
        locked.current = false
      }
    })
  }

  function refresh() {
    if (locked.current || pending) return
    startTransition(() => router.refresh())
  }

  function openDetails(trigger: HTMLAnchorElement, event: MouseEvent<HTMLAnchorElement>) {
    if (!isPlainClick(event)) return
    event.preventDefault()
    const target = new URL(trigger.href)
    const params = target.searchParams
    startOpening(() => {
      setOpening({
        batch: params.get('batch'),
        ttsJob: params.get('ttsJob'),
        ttsRevision: params.get('ttsRevision'),
        ttsBatch: params.get('ttsBatch'),
      })
      router.push(`${target.pathname}${target.search}${target.hash}`, { scroll: false })
    })
  }

  function closeSheet() {
    startClosing(() =>
      router.replace(taskCenterHref(query, { batch: undefined, q: '', runPage: 1, view: 'all' }), {
        scroll: false,
      }),
    )
  }

  function closeAudioBatchSheet() {
    startClosing(() =>
      router.replace(taskCenterHref(query, { ttsBatch: undefined }), { scroll: false }),
    )
  }

  function closeAudioSheet() {
    startClosing(() =>
      router.replace(taskCenterHref(query, { ttsJob: undefined }), { scroll: false }),
    )
  }

  const submittedRunIds =
    lastSubmission?.batchId === selectedBatch?.id ? lastSubmission?.runIds : undefined
  const feedback =
    result && !result.dismissed ? (
      <TaskOperationFeedback
        result={result}
        query={query}
        onDismiss={() => {
          setResult((current) => (current ? { ...current, dismissed: true } : null))
          if (sheetOpen) {
            document
              .querySelector<HTMLElement>(
                '[data-slot="task-details-scroll"] [role="tab"][aria-selected="true"]',
              )
              ?.focus({ preventScroll: true })
          } else pageFocus.current?.focus({ preventScroll: true })
        }}
      />
    ) : null
  return (
    <div
      data-slot="admin-page"
      ref={pageFocus}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-4 outline-none"
    >
      <h1 className="sr-only">任务中心</h1>
      {!sheetOpen && feedback}
      <Tabs
        value={taskTabs.tab}
        onValueChange={(value) => {
          if (value !== 'text' && value !== 'audio') return
          taskTabs.select(
            value,
            taskCenterHref(query, {
              tab: value,
              batch: undefined,
              ttsJob: undefined,
              q: '',
              runPage: 1,
              view: 'all',
            }),
          )
        }}
        className="-mx-2 min-w-0 gap-4 overflow-x-clip px-2"
      >
        <TabsList variant="line" motion="slide" aria-label="任务类型" className="gap-4 px-0">
          <TaskTypeTab value="text" label="内容生成" activity={activity.text} />
          <TaskTypeTab value="audio" label="音频生成" activity={activity.audio} />
        </TabsList>
        <TabsContent
          value="text"
          motion="slide"
          {...pendingPanelProps(taskTabs.pending, 'flex min-w-0 flex-col gap-4')}
        >
          {textLoaded ? (
            <PendingNavigationScope>
              <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
                <FilterForm
                  aria-label="筛选文本任务"
                  resetParams={['page', 'batch', 'q', 'runPage', 'view']}
                  key={`${query.search}:${query.status}`}
                  action="/dashboard/tasks"
                >
                  <input type="hidden" data-filter-scope name="tab" value="text" />

                  <Field className="min-w-0 w-full md:w-64">
                    <FieldLabel htmlFor="batch-search">任务名称或批次 ID</FieldLabel>
                    <InputGroup>
                      <InputGroupAddon align="inline-start">
                        <Search aria-hidden="true" />
                      </InputGroupAddon>
                      <InputGroupInput
                        key={query.search}
                        id="batch-search"
                        name="search"
                        defaultValue={query.search}
                        placeholder="搜索任务名称或批次 ID，按回车查找"
                        aria-label="搜索任务名称或批次 ID"
                        maxLength={200}
                      />
                    </InputGroup>
                  </Field>
                  <FilterSelect
                    name="status"
                    value={query.status}
                    allValue="all"
                    allLabel="全部状态"
                    ariaLabel="执行状态"
                    className="w-full md:w-48"
                    options={[
                      { value: 'attention', label: '失败、部分成功或取消' },
                      { value: 'running', label: '执行中' },
                      { value: 'pending', label: '排队中' },
                      { value: 'succeeded', label: '全部成功' },
                    ]}
                  />
                </FilterForm>
                <ActionGroup
                  secondary={
                    <LoadingButton
                      variant="outline"
                      loading={pending && pendingRunIds.length === 0}
                      disabled={pending}
                      loadingLabel="正在刷新任务…"
                      onClick={refresh}
                    >
                      <RefreshCw aria-hidden="true" data-icon="inline-start" />
                      刷新
                    </LoadingButton>
                  }
                  primary={
                    <Button variant="outline" render={<Link href="/dashboard/content-plans" />}>
                      <Sparkles aria-hidden="true" data-icon="inline-start" />
                      打开内容助手
                    </Button>
                  }
                />
              </div>
              <FilterChips
                resetHref={taskCenterHref(query, {
                  tab: 'text',
                  search: '',
                  status: 'all',
                  page: 1,
                  batch: undefined,
                  q: '',
                  runPage: 1,
                  view: 'all',
                })}
                searchParams={Object.fromEntries(
                  new URLSearchParams(taskCenterHref(query).split('?')[1]),
                )}
                resetParams={['page', 'batch', 'q', 'runPage', 'view']}
                filters={[
                  { name: 'search', value: query.search, label: `任务：${query.search}` },
                  {
                    name: 'status',
                    value: query.status,
                    defaultValue: 'all',
                    label: `执行状态：${query.status === 'attention' ? '失败、部分成功或取消' : query.status === 'running' ? '执行中' : query.status === 'pending' ? '排队中' : '全部成功'}`,
                  },
                ]}
              />
              <PendingRegion>
                <BatchTaskList
                  batches={batches}
                  query={query}
                  canWrite={canWrite}
                  canViewTechnicalDetails={canViewTechnicalDetails}
                  batchControls={
                    canWrite
                      ? (batch) => (
                          <BatchRunControls
                            batch={batch}
                            busy={pending}
                            onPause={() => pauseBatch(batch)}
                            onContinue={() => continueRepetition(batch)}
                          />
                        )
                      : undefined
                  }
                  onOpen={(element, event) => {
                    returnFocus.current = element
                    openDetails(element, event)
                  }}
                />
              </PendingRegion>
              <PaginationBar
                numbered
                page={query.page}
                total={total}
                pageSize={pageSize}
                unit="批"
                label="批次分页"
                searchParams={{}}
                hrefForPage={(page) =>
                  taskCenterHref(query, {
                    tab: 'text',
                    page,
                    batch: undefined,
                    q: '',
                    runPage: 1,
                    view: 'all',
                  })
                }
              />
            </PendingNavigationScope>
          ) : (
            // The server renders text batches only for the text tab; this shows while it does.
            <PendingPanelSkeleton />
          )}
        </TabsContent>
        <TabsContent
          value="audio"
          motion="slide"
          {...pendingPanelProps(taskTabs.pending, 'flex min-w-0 flex-col gap-4')}
        >
          <PendingNavigationScope>
            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
              <FilterForm
                aria-label="筛选音频任务"
                action="/dashboard/tasks"
                resetParams={audioFilterResetParams}
                key={`${query.audioSearch}:${query.audioStatus}:${query.audioTrigger}`}
              >
                <input type="hidden" data-filter-scope name="tab" value="audio" />
                <Field className="min-w-0 w-full md:w-64">
                  <FieldLabel htmlFor="audio-search">单词</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon align="inline-start">
                      <Search aria-hidden="true" />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="audio-search"
                      name="audioSearch"
                      defaultValue={query.audioSearch}
                      placeholder="搜索单词，多个用逗号分隔"
                      maxLength={MAX_WORD_SEARCH_LENGTH}
                    />
                  </InputGroup>
                </Field>
                <FilterSelect
                  name="audioStatus"
                  value={query.audioStatus}
                  allValue="all"
                  allLabel="全部状态"
                  ariaLabel="执行状态"
                  className="w-full md:w-48"
                  options={[
                    { value: 'attention', label: '失败、部分成功或取消' },
                    { value: 'running', label: '执行中' },
                    { value: 'pending', label: '排队中' },
                    { value: 'succeeded', label: '全部成功' },
                  ]}
                />
                <FilterSelect
                  name="audioTrigger"
                  value={query.audioTrigger}
                  allValue="all"
                  allLabel="全部来源"
                  ariaLabel="任务来源"
                  className="w-full md:w-40"
                  options={[
                    { value: 'automatic', label: '自动生成' },
                    { value: 'manual', label: '手动补全' },
                    { value: 'external_import', label: '导入' },
                  ]}
                />
              </FilterForm>
              <div className="flex flex-wrap items-center gap-2" data-slot="audio-task-actions">
                <LoadingButton
                  variant="outline"
                  loading={pending && pendingRunIds.length === 0}
                  disabled={pending}
                  loadingLabel="正在刷新音频任务…"
                  onClick={refresh}
                >
                  <RefreshCw aria-hidden="true" data-icon="inline-start" />
                  刷新
                </LoadingButton>
                {canRetryAudio && failedAudioJobs.length > 0 ? (
                  <LoadingButton
                    variant="outline"
                    loading={audioRetrying}
                    disabled={audioRetrying}
                    loadingLabel="正在提交音频重试"
                    onClick={() => setAudioRetryRows(failedAudioJobs)}
                  >
                    重试本页失败任务（{failedAudioJobs.length}）
                  </LoadingButton>
                ) : null}
              </div>
            </div>
            <FilterChips
              resetHref={taskCenterHref(query, {
                tab: 'audio',
                audioSearch: '',
                audioStatus: 'all',
                audioTrigger: 'all',
                audioPage: 1,
                ttsJob: undefined,
              })}
              searchParams={Object.fromEntries(
                new URLSearchParams(taskCenterHref(query).split('?')[1]),
              )}
              resetParams={audioFilterResetParams}
              filters={[
                {
                  name: 'audioSearch',
                  value: query.audioSearch,
                  label: `单词：${query.audioSearch}`,
                },
                {
                  name: 'audioStatus',
                  value: query.audioStatus,
                  defaultValue: 'all',
                  label: `执行状态：${{ attention: '失败、部分成功或取消', running: '执行中', pending: '排队中', succeeded: '全部成功', all: '全部' }[query.audioStatus]}`,
                },
                {
                  name: 'audioTrigger',
                  value: query.audioTrigger,
                  defaultValue: 'all',
                  label: `来源：${query.audioTrigger === 'all' ? '全部' : ttsJobTriggerLabels[query.audioTrigger]}`,
                },
              ]}
            />
            <PendingRegion>
              <TtsJobList
                jobs={ttsJobs}
                batchHref={(ttsBatch) =>
                  taskCenterHref(query, {
                    ttsBatch,
                    ttsBatchSearch: query.audioSearch,
                    ttsJob: undefined,
                  })
                }
                onRetry={
                  canRetryAudio
                    ? (jobId, revisionId) =>
                        setAudioRetryRows(
                          ttsJobs
                            .filter(
                              (row) =>
                                row.id === jobId &&
                                (!revisionId || row.taskRevisionId === revisionId),
                            )
                            .slice(0, 1),
                        )
                    : undefined
                }
                retrying={audioRetrying}
                filtered={Boolean(
                  query.audioSearch || query.audioStatus !== 'all' || query.audioTrigger !== 'all',
                )}
                detailHref={(ttsJob, ttsRevision, ttsAttempt) =>
                  taskCenterHref(query, {
                    ttsJob,
                    ttsRevision: ttsRevision ?? undefined,
                    ttsAttempt,
                  })
                }
                onOpen={(trigger, event) => {
                  audioReturnFocus.current = trigger
                  openDetails(trigger, event)
                }}
              />
            </PendingRegion>
            <PaginationBar
              page={query.audioPage}
              total={audioTotal}
              pageSize={audioPageSize}
              unit="条"
              label="音频任务分页"
              scroll={false}
              hrefForPage={(audioPage) =>
                taskCenterHref(query, { tab: 'audio', audioPage, ttsJob: undefined })
              }
            />
          </PendingNavigationScope>
        </TabsContent>
      </Tabs>

      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => {
          if (!open) closeSheet()
        }}
      >
        <SheetContent
          ref={batchSheetRef}
          initialFocus={batchSheetRef}
          className="gap-0 overflow-hidden min-h-0 min-w-0 data-[side=right]:w-full xl:data-[side=right]:w-[80vw]"
          finalFocus={() =>
            returnFocus.current?.isConnected ? returnFocus.current : pageFocus.current
          }
        >
          <SheetHeader className="gap-2 border-b pb-3">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 pr-8">
              <div className="min-w-0">
                <SheetTitle className="wrap-anywhere">
                  {shownBatch?.schemeName ?? '无法打开批次'}
                </SheetTitle>
                {shownBatch ? (
                  <SheetDescription className="mt-1 text-xs wrap-anywhere">
                    {contentScopeText(shownBatch.scopes)}
                  </SheetDescription>
                ) : null}
              </div>
              {shownBatch && canWrite && (
                <div className="flex shrink-0 items-center gap-2">
                  <BatchRunControls
                    batch={shownBatch}
                    busy={pending || batchLoading}
                    prominent
                    onPause={() => pauseBatch(shownBatch)}
                    onContinue={() => continueRepetition(shownBatch)}
                    onDialogChange={setConfirming}
                  />
                </div>
              )}
            </div>
            {shownBatch && (
              <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
                <dl className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-xs">
                  <div className="flex flex-wrap gap-x-2">
                    <dt className="text-muted-foreground">提交时间</dt>
                    <dd className="tabular-nums">
                      <time className="tabular-nums" dateTime={shownBatch.createdAt}>
                        {formatExactDateTime(new Date(shownBatch.createdAt))}
                      </time>
                    </dd>
                  </div>
                  {canViewTechnicalDetails && (
                    <div className="flex min-w-0 flex-wrap gap-x-2">
                      <dt className="text-muted-foreground">原定模型</dt>
                      <dd className="min-w-0 wrap-anywhere">
                        {models.find(
                          (model) => model.modelVersionId === shownBatch.model.modelVersionId,
                        )?.modelDisplayName ??
                          (shownBatch.model.model || '未记录')}
                      </dd>
                    </div>
                  )}
                </dl>
                {canReadAudit && <AuditLogLink id={shownBatch.id} />}
              </div>
            )}
            {shownBatch && (
              <RepetitionStopStatus
                stops={shownBatch.repetitionStops}
                outputStops={shownBatch.outputStops}
                pausedCount={shownBatch.pausedCount}
              />
            )}
          </SheetHeader>
          {batchLoading ? (
            <TaskDetailsLoading />
          ) : selectedBatch ? (
            <PendingNavigationScope>
              <BatchTaskDetails
                key={selectedBatch.id}
                batch={selectedBatch}
                query={query}
                submittedRunIds={submittedRunIds}
                feedback={result?.batchId === selectedBatch.id ? feedback : null}
                busy={pending}
                pendingRunIds={pendingRunIds}
                canWrite={canWrite}
                canViewTechnicalDetails={canViewTechnicalDetails}
                canReadAudit={canReadAudit}
                models={models}
                onCancel={(id) => execute('cancel', [id])}
                onRepeat={(ids, note, modelId) => execute('repeat', ids, note, modelId)}
                onRefresh={refresh}
                onDialogChange={setConfirming}
                isRefreshing={pending && pendingRunIds.length === 0}
              />
            </PendingNavigationScope>
          ) : (
            <Empty>
              <EmptyTitle>未找到该批次</EmptyTitle>
              <EmptyDescription>
                批次可能已不存在，或当前账号无法读取。关闭明细后可重新选择批次。
              </EmptyDescription>
            </Empty>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={audioRetryRows.length > 0}
        onOpenChange={(open) => {
          if (!open && !audioRetrying) setAudioRetryRows([])
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {audioRetryBatch
                ? `重试 ${audioRetryBatch.wordCounts.failed} 个词条的失败音频？`
                : `重试 ${audioRetryRows.length} 个音频任务？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {audioRetryBatch?.mode === 'replace'
                ? '使用当前启用的语音服务重新替换失败的音频，新音频生成成功后才替换旧音频。'
                : '使用当前启用的语音服务，为原内容版本补全音频。'}
              会向服务商发起请求，可能产生费用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <TtsExecutionSummary execution={audioExecution} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={audioRetrying}>取消</AlertDialogCancel>
            <LoadingButton
              loading={audioRetrying}
              disabled={audioRetrying || !ttsExecutionReady(audioExecution)}
              onClick={async () => {
                await retryAudio(audioRetryVersionIds, audioRetryRevisionIds, audioRetryBatchIds)
                setAudioRetryRows([])
              }}
            >
              确认重试
            </LoadingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <PendingNavigationScope>
        <TtsBatchSheet
          loading={audioBatchLoading}
          open={audioBatchOpen}
          onClose={closeAudioBatchSheet}
          finalFocus={() =>
            audioReturnFocus.current?.isConnected ? audioReturnFocus.current : pageFocus.current
          }
          query={query}
          batch={shownAudioBatch}
          versions={ttsBatchVersions}
          selected={query.ttsBatch ? selectedTtsJob : null}
          canRetry={canRetryAudio}
          execution={audioExecution}
          showTechnical={canViewTechnicalDetails}
          retrying={audioRetrying}
          onRetry={setAudioRetryRows}
          refreshing={pending && pendingRunIds.length === 0}
          onRefresh={refresh}
        />
      </PendingNavigationScope>

      <Sheet
        open={audioSheetOpen}
        onOpenChange={(open) => {
          if (!open) closeAudioSheet()
        }}
      >
        <SheetContent
          className="overflow-hidden min-h-0 min-w-0 data-[side=right]:w-full md:data-[side=right]:w-[min(50rem,92vw)]"
          finalFocus={() =>
            audioReturnFocus.current?.isConnected ? audioReturnFocus.current : pageFocus.current
          }
        >
          <SheetHeader className="border-b pb-4">
            <SheetTitle>音频任务</SheetTitle>
            {shownAudioJob ? (
              <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span>{ttsJobSourceLabel(shownAudioJob)}</span>
                <span className="text-muted-foreground/60">·</span>
                <span>
                  {shownAudioJob.wordCount} 个词条 · {shownAudioJob.itemCount} 项音频
                </span>
                <span className="text-muted-foreground/60">·</span>
                <span className="tabular-nums">
                  提交于 {formatExactDateTime(shownAudioJob.createdAt)}
                </span>
              </SheetDescription>
            ) : null}
          </SheetHeader>
          {audioLoading ? (
            <TaskDetailsLoading panes={1} />
          ) : selectedTtsJob ? (
            <TtsJobItemList
              key={`${selectedTtsJob.job.taskKey ?? selectedTtsJob.job.id}:${query.ttsAttempt ?? 'latest'}`}
              focusAttemptId={query.ttsAttempt}
              detail={selectedTtsJob}
              canRetry={canRetryAudio}
              execution={audioExecution}
              showTechnical={canViewTechnicalDetails}
            />
          ) : (
            <Empty>
              <EmptyTitle>未找到该音频任务</EmptyTitle>
              <EmptyDescription>
                任务可能已不存在，或当前账号无法读取。关闭后可重新选择任务。
              </EmptyDescription>
            </Empty>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}

function TaskTypeTab({
  value,
  label,
  activity,
}: {
  value: 'text' | 'audio'
  label: string
  activity: GenerationTaskActivity['text']
}) {
  if (!activity) return <TabsTrigger value={value}>{label}</TabsTrigger>
  const description = activity === 'running' ? '有任务正在生成' : '有任务排队中'
  return (
    <Tooltip>
      <TooltipTrigger
        render={<TabsTrigger value={value} aria-label={`${label}，${description}`} />}
      >
        <BadgeDot tone={activity === 'running' ? 'accent' : 'neutral'} active />
        {label}
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  )
}
