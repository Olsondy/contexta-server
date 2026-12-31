'use client'

import { ArrowRight, Check, ChevronRight, ClipboardCheck, RefreshCw, Undo2 } from 'lucide-react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { ActionGroup } from '@/components/action-group'
import { BulkConfirmDialog, BulkSelectionActions } from '@/components/bulk-selection'
import { SheetActions } from '@/components/sheet-layout'
import { RevisionStatusBadge } from '@/components/status-badges'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { useDepartingRows } from '@/hooks/use-departing-rows'
import type { ReviewReadinessReasonCode } from '@/modules/content/review-readiness'

type ReviewAction = (state: ContentActionState, data: FormData) => Promise<ContentActionState>

export type ReviewQueueRow = {
  revisionId: string
  revisionNumber: number
  wordHref: string
  lemma: string
  purposeName: string
  wordbooks: Array<{ id: string; name: string }>
  submittedByName: string
  submittedAt: string
  submittedByYou: boolean
  note: string | null
  operatorNote: string | null
  contentHash: string | null
  hasContent: boolean
  ready: boolean
  reasons: ReviewReadinessReasonCode[]
  approveAction: ReviewAction | null
  returnAction: ReviewAction | null
}

/** Full content of the revision whose sheet is open; the server loads it for that one row only. */
export type ReviewQueueOpenedContent = {
  revisionId: string
  ipa: string | null
  mock: boolean
  content: ReactNode
  generationDetails: ReactNode
}

const readinessLabels: Record<ReviewReadinessReasonCode, string> = {
  revision_not_found: '内容版本不存在',
  revision_not_latest: '已有更新的内容版本',
  word_archived: '词条已归档',
  content_owner_unavailable: '内容主题已归档',
  frozen_contract_missing: '缺少冻结的内容方案',
  content_missing: '缺少生成内容',
  content_schema_invalid: '内容结构不完整',
  content_hash_mismatch: '内容校验不一致',
  client_projection_invalid: '内容暂不符合学习端要求',
}

const revisionIdOf = (row: ReviewQueueRow) => row.revisionId

export function ReviewQueue({
  rows,
  opened,
  total,
  filtered = false,
  canApprove,
  approveSelectedAction,
  returnSelectedAction,
  toolbar,
  filterChips,
}: {
  rows: ReviewQueueRow[]
  opened: ReviewQueueOpenedContent | null
  total: number
  filtered?: boolean
  canApprove: boolean
  approveSelectedAction: ReviewAction
  returnSelectedAction: ReviewAction
  toolbar?: ReactNode
  filterChips?: ReactNode
}) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [selected, setSelected] = useState<string[]>([])
  // The open sheet lives in the URL so its content loads on demand; the sheet itself opens at once.
  const [openedId, setOpenedId] = useOptimistic(searchParams.get('revision'))
  const [, startSheetNavigation] = useTransition()
  const [returnId, setReturnId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [operation, setOperation] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const actionLock = useRef(false)
  const refreshRef = useRef<HTMLButtonElement>(null)
  const sheetTriggerRef = useRef<HTMLButtonElement | null>(null)
  const returnTriggerRef = useRef<HTMLButtonElement | null>(null)
  // Every queued version can be returned; only those that pass their checks can be approved.
  const eligible = canApprove ? rows.map((row) => row.revisionId).slice(0, 100) : []
  const selectedIds = selected.filter((id) => eligible.includes(id))
  const selectedRows = rows.filter((row) => selectedIds.includes(row.revisionId))
  const approveRows = selectedRows.filter((row) => row.ready)
  const returnNoteId = useId()
  const { visible, leaving, bodyRef, depart } = useDepartingRows(rows, revisionIdOf)
  const asConfirmItems = (items: ReviewQueueRow[]) =>
    items.map((row) => ({
      id: row.revisionId,
      label: row.lemma,
      detail: `第 ${row.revisionNumber} 版`,
    }))
  const current = rows.find((row) => row.revisionId === openedId)
  const currentContent = opened && opened.revisionId === current?.revisionId ? opened : null
  const returning = rows.find((row) => row.revisionId === returnId)

  function sheetHref(revisionId: string | null) {
    const next = new URLSearchParams(searchParams)
    if (revisionId) next.set('revision', revisionId)
    else next.delete('revision')
    return next.size ? `${pathname}?${next}` : pathname
  }

  function navigateSheet(revisionId: string | null) {
    startSheetNavigation(() => {
      setOpenedId(revisionId)
      router.replace(sheetHref(revisionId), { scroll: false })
    })
  }

  function perform(action: ReviewAction, data: FormData, ids: string[], key: string) {
    if (actionLock.current || pending) return
    actionLock.current = true
    setOperation(key)
    setError(null)
    startTransition(async () => {
      try {
        const result = await action({}, data)
        if (result.error) {
          setError(result.error)
          toast.error(result.error)
        } else if (result.success) {
          toast.success(result.success)
          depart(ids)
          setSelected((value) => value.filter((id) => !ids.includes(id)))
          setReturnId(null)
          if (openedId) navigateSheet(null)
          else router.refresh()
        }
      } catch {
        const message = '操作未完成，请点击“刷新”确认状态后重试。'
        setError(message)
        toast.error(message)
      } finally {
        actionLock.current = false
      }
    })
  }

  function openContent(row: ReviewQueueRow, trigger: HTMLButtonElement) {
    sheetTriggerRef.current = trigger
    setError(null)
    navigateSheet(row.revisionId)
  }

  function rowActions(row: ReviewQueueRow, size: 'default' | 'sm' = 'sm') {
    if (!canApprove) return null
    return (
      <>
        {row.approveAction && row.ready ? (
          <LoadingButton
            size={size}
            disabled={pending}
            loading={pending && operation === row.revisionId}
            loadingLabel="正在批准…"
            onClick={() => {
              if (row.approveAction)
                perform(row.approveAction, new FormData(), [row.revisionId], row.revisionId)
            }}
          >
            {size === 'default' ? <Check aria-hidden="true" data-icon="inline-start" /> : null}
            批准
          </LoadingButton>
        ) : null}
        {row.returnAction ? (
          <Button
            variant="destructive"
            size={size}
            disabled={pending}
            onClick={(event) => {
              returnTriggerRef.current = event.currentTarget
              setError(null)
              setReturnId(row.revisionId)
            }}
          >
            {size === 'default' ? <Undo2 aria-hidden="true" data-icon="inline-start" /> : null}
            退回
          </Button>
        ) : null}
      </>
    )
  }

  const failure = error ? (
    <Alert variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null

  const returnDialog = (
    <AlertDialog
      open={Boolean(returning)}
      onOpenChange={(open) => {
        if (!open && !pending) setReturnId(null)
      }}
    >
      <AlertDialogContent
        finalFocus={() =>
          returnTriggerRef.current?.isConnected ? returnTriggerRef.current : refreshRef.current
        }
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            退回 {returning?.lemma} 的第 {returning?.revisionNumber} 版？
          </AlertDialogTitle>
          <AlertDialogDescription>退回后该内容版本会回到草稿状态。</AlertDialogDescription>
        </AlertDialogHeader>
        <form
          key={returnId}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            if (!String(data.get('note') ?? '').trim()) {
              setError('请填写退回原因。')
              return
            }
            if (returning?.returnAction)
              perform(returning.returnAction, data, [returning.revisionId], 'return')
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="review-return-note">退回原因（必填）</Label>
            <Textarea
              id="review-return-note"
              name="note"
              placeholder="说明需要修改的具体内容"
              required
              maxLength={200}
              disabled={pending}
            />
          </div>
          {failure}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <LoadingButton
              type="submit"
              variant="destructive"
              loading={pending}
              loadingLabel="正在退回…"
            >
              确认退回
            </LoadingButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-8 gap-y-5">
        {toolbar}
        <ActionGroup
          className="ml-auto min-h-11 md:min-h-8 pointer-coarse:min-h-11"
          secondary={
            canApprove ? (
              <BulkSelectionActions
                count={selectedIds.length}
                unit="个版本"
                onClear={() => setSelected([])}
              >
                <BulkConfirmDialog
                  triggerLabel={`批准所选版本（${approveRows.length}）`}
                  triggerIcon={<Check aria-hidden="true" data-icon="inline-start" />}
                  triggerVariant="default"
                  triggerDisabled={pending || approveRows.length === 0}
                  title={`批准 ${approveRows.length} 个内容版本？`}
                  description="批准后版本内容冻结，随词本发布后才会提供给学习端。"
                  itemsLabel="涉及版本"
                  items={asConfirmItems(approveRows)}
                  confirmLabel="确认批准"
                  confirmVariant="default"
                  loadingLabel="正在批准所选版本…"
                  action={approveSelectedAction}
                  onSuccess={() => {
                    depart(approveRows.map(revisionIdOf))
                    setSelected([])
                  }}
                >
                  {approveRows.map((row) => (
                    <input
                      key={row.revisionId}
                      type="hidden"
                      name="revisionIds"
                      value={row.revisionId}
                    />
                  ))}
                  {approveRows.length < selectedRows.length ? (
                    <p className="text-sm text-muted-foreground">
                      另有 {selectedRows.length - approveRows.length} 个版本未通过检查，不会处理。
                    </p>
                  ) : null}
                </BulkConfirmDialog>
                <BulkConfirmDialog
                  triggerLabel={`退回草稿（${selectedRows.length}）`}
                  triggerIcon={<Undo2 aria-hidden="true" data-icon="inline-start" />}
                  triggerVariant="destructive"
                  triggerDisabled={pending}
                  title={`退回 ${selectedRows.length} 个内容版本？`}
                  description="退回后这些内容版本会回到草稿状态。"
                  itemsLabel="涉及版本"
                  items={asConfirmItems(selectedRows)}
                  confirmLabel="确认退回"
                  confirmVariant="destructive"
                  loadingLabel="正在退回所选版本…"
                  action={returnSelectedAction}
                  onSuccess={() => {
                    depart(selectedRows.map(revisionIdOf))
                    setSelected([])
                  }}
                >
                  {selectedRows.map((row) => (
                    <input
                      key={row.revisionId}
                      type="hidden"
                      name="revisionIds"
                      value={row.revisionId}
                    />
                  ))}
                  <div className="space-y-2">
                    <Label htmlFor={returnNoteId}>退回原因（必填）</Label>
                    <Textarea
                      id={returnNoteId}
                      name="note"
                      placeholder="说明需要修改的具体内容"
                      required
                      maxLength={200}
                    />
                  </div>
                </BulkConfirmDialog>
              </BulkSelectionActions>
            ) : null
          }
          primary={
            <LoadingButton
              ref={refreshRef}
              variant="outline"
              disabled={pending}
              loading={pending && operation === 'refresh'}
              loadingLabel="正在刷新审核队列…"
              onClick={() => {
                setOperation('refresh')
                setError(null)
                startTransition(() => router.refresh())
              }}
            >
              <RefreshCw aria-hidden="true" data-icon="inline-start" />
              刷新
            </LoadingButton>
          }
          menu={
            canApprove ? null : (
              <span className="text-sm text-muted-foreground">当前角色仅可查看</span>
            )
          }
        />
      </div>
      {filterChips}
      {!current && !returning ? failure : null}
      <div className="min-w-0 rounded-lg border bg-card">
        <Table>
          <TableCaption className="sr-only">待审核词条版本</TableCaption>
          <TableHeader>
            <TableRow>
              {canApprove ? (
                <TableHead className="w-10 px-3">
                  <Checkbox
                    aria-label="选择本页版本"
                    disabled={pending || eligible.length === 0}
                    checked={eligible.length > 0 && selectedIds.length === eligible.length}
                    indeterminate={selectedIds.length > 0 && selectedIds.length < eligible.length}
                    onCheckedChange={(checked) => setSelected(checked ? eligible : [])}
                  />
                </TableHead>
              ) : null}
              <TableHead>词条</TableHead>
              <TableHead>学习用途</TableHead>
              <TableHead>所属词本</TableHead>
              <TableHead>版本</TableHead>
              <TableHead>送审人</TableHead>
              <TableHead aria-sort="ascending">送审时间</TableHead>
              <TableHead>备注</TableHead>
              <TableHead>检查结果</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody ref={bodyRef}>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={canApprove ? 10 : 9} className="whitespace-normal">
                  <Empty>
                    <EmptyMedia variant="icon">
                      <ClipboardCheck />
                    </EmptyMedia>
                    <EmptyTitle>
                      {total > 0
                        ? '当前页暂无待审核词条'
                        : filtered
                          ? '没有符合条件的待审核版本'
                          : '暂无待审核词条'}
                    </EmptyTitle>
                    <EmptyDescription>
                      {total > 0
                        ? '请切换到其他页查看待审核版本。'
                        : filtered
                          ? '调整或清除筛选条件后重试。'
                          : '词条版本提交审核后会出现在这里。'}
                    </EmptyDescription>
                  </Empty>
                </TableCell>
              </TableRow>
            ) : (
              visible.map((row) => (
                <TableRow
                  key={row.revisionId}
                  data-row-id={row.revisionId}
                  data-leaving={leaving.has(row.revisionId) || undefined}
                  inert={leaving.has(row.revisionId)}
                  className="data-leaving:translate-x-8 data-leaving:opacity-0 data-leaving:transition-[translate,opacity] data-leaving:duration-(--duration-reveal-exit)"
                  data-state={selectedIds.includes(row.revisionId) ? 'selected' : undefined}
                >
                  {canApprove ? (
                    <TableCell className="px-3">
                      <Checkbox
                        aria-label={`选择 ${row.lemma} 的第 ${row.revisionNumber} 版`}
                        disabled={pending || !eligible.includes(row.revisionId)}
                        checked={selectedIds.includes(row.revisionId)}
                        onCheckedChange={(checked) =>
                          setSelected(
                            checked
                              ? [...selectedIds, row.revisionId].slice(0, 100)
                              : selectedIds.filter((id) => id !== row.revisionId),
                          )
                        }
                      />
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <button
                      type="button"
                      lang="en"
                      className="ctxa-type-word max-w-48 cursor-pointer pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-left font-medium whitespace-normal wrap-anywhere underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      onClick={(event) => openContent(row, event.currentTarget)}
                    >
                      {row.lemma}
                    </button>
                  </TableCell>
                  <TableCell className="max-w-48 whitespace-normal wrap-anywhere">
                    {row.purposeName}
                  </TableCell>
                  <TableCell className="max-w-56 whitespace-normal">
                    {row.wordbooks.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {row.wordbooks.map((wordbook) => (
                          <Badge
                            key={wordbook.id}
                            variant="outline"
                            render={<Link href={`/dashboard/wordbooks/${wordbook.id}`} />}
                          >
                            {wordbook.name}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">未加入词本</span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-sm">v{row.revisionNumber}</TableCell>
                  <TableCell>
                    <span className="block max-w-40 whitespace-normal wrap-anywhere">
                      {row.submittedByName}
                    </span>
                    {row.submittedByYou ? (
                      <p className="mt-1 text-xs text-muted-foreground">由你送审</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {row.submittedAt}
                  </TableCell>
                  <TableCell className="min-w-40 max-w-72 whitespace-normal wrap-anywhere">
                    <ReviewNote note={row.note} />
                    {row.operatorNote ? (
                      <div className="mt-1 text-muted-foreground">
                        <ReviewNote note={`补充说明：${row.operatorNote}`} />
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="max-w-56 whitespace-normal">
                    <Readiness row={row} />
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(event) => openContent(row, event.currentTarget)}
                      >
                        {row.hasContent ? '查看内容' : '查看记录'}
                      </Button>
                      {rowActions(row)}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <Sheet
        open={Boolean(current)}
        onOpenChange={(open) => {
          if (!open) navigateSheet(null)
        }}
      >
        <SheetContent
          className="min-h-0 overflow-hidden gap-0 data-[side=right]:w-full sm:data-[side=right]:w-[92vw] sm:max-w-272"
          finalFocus={() =>
            sheetTriggerRef.current?.isConnected ? sheetTriggerRef.current : refreshRef.current
          }
        >
          {current ? (
            <>
              <SheetHeader className="border-b px-6 py-5 pr-12">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                  <SheetTitle lang="en" className="ctxa-type-word text-3xl font-bold wrap-anywhere">
                    {current.lemma}
                  </SheetTitle>
                  {currentContent?.ipa ? (
                    <span className="text-base text-muted-foreground wrap-anywhere">
                      {currentContent.ipa}
                    </span>
                  ) : null}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Badge variant="outline">v{current.revisionNumber}</Badge>
                  <RevisionStatusBadge status="in_review" />
                  {currentContent?.mock ? (
                    <Badge variant="outline">
                      <BadgeLabel>Mock 模型 · 非生产</BadgeLabel>
                    </Badge>
                  ) : null}
                </div>
                <SheetDescription className="mt-2 wrap-anywhere">
                  {current.submittedByName} · {current.submittedAt}
                  {current.submittedByYou ? ' · 由你送审' : ''}
                </SheetDescription>
              </SheetHeader>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
                <div className="mx-auto max-w-[72ch] space-y-6 wrap-anywhere">
                  {!current.ready ? (
                    <Alert variant="destructive">
                      <AlertTitle>暂不可批准</AlertTitle>
                      <AlertDescription>
                        {current.reasons.map((reason) => readinessLabels[reason]).join('；')}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {!returning ? failure : null}
                  {currentContent ? (
                    (currentContent.content ?? (
                      <p className="text-sm text-muted-foreground">此版本暂无可预览的生成内容。</p>
                    ))
                  ) : (
                    <ContentLoading />
                  )}
                  <details className="border-t pt-5 text-sm">
                    <summary className="cursor-pointer font-medium">审核信息与版本标识</summary>
                    <dl className="mt-4 space-y-3">
                      <AuditField label="送审人">{current.submittedByName}</AuditField>
                      <AuditField label="送审时间">{current.submittedAt}</AuditField>
                      <AuditField label="送审备注">{current.note ?? '未填写'}</AuditField>
                      <AuditField label="补充说明">{current.operatorNote ?? '未填写'}</AuditField>
                      <AuditField label="检查结果">
                        <Readiness row={current} />
                      </AuditField>
                      <AuditField label="内容哈希">
                        <span className="font-mono text-xs">{current.contentHash ?? '未记录'}</span>
                      </AuditField>
                      <AuditField label="版本标识">
                        <span className="font-mono text-xs">{current.revisionId}</span>
                      </AuditField>
                    </dl>
                    {currentContent?.generationDetails ? (
                      <div className="mt-4">{currentContent.generationDetails}</div>
                    ) : null}
                  </details>
                </div>
              </div>
              <SheetActions className="shrink-0 flex-row flex-wrap items-center justify-between gap-3 border-t px-6 py-4">
                <p className="text-sm text-muted-foreground">
                  批准后内容冻结，发布所属词本后学习端才能看到。
                </p>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-4 md:gap-2 pointer-coarse:gap-4">
                  <Button variant="outline" render={<Link href={current.wordHref} />}>
                    查看词条
                    <ArrowRight aria-hidden="true" data-icon="inline-end" />
                  </Button>
                  {rowActions(current, 'default')}
                  {!canApprove ? (
                    <span className="text-sm text-muted-foreground">当前角色仅可查看</span>
                  ) : null}
                </div>
              </SheetActions>
              {returnDialog}
            </>
          ) : null}
        </SheetContent>
      </Sheet>
      {!current ? returnDialog : null}
    </>
  )
}

function ContentLoading() {
  return (
    <div role="status" aria-label="正在加载内容" className="space-y-4">
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="mt-6 h-5 w-28" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  )
}

function Readiness({ row }: { row: ReviewQueueRow }) {
  return (
    <>
      <Badge variant="status">
        <BadgeDot tone={row.ready ? 'success' : 'warning'} />
        <BadgeLabel>{row.ready ? '可批准' : '暂不可批准'}</BadgeLabel>
      </Badge>
      {row.reasons.length > 0 ? (
        <ul className="mt-1 space-y-1 text-sm text-destructive">
          {row.reasons.map((reason) => (
            <li key={reason}>{readinessLabels[reason]}</li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

export function ReviewNote({ note }: { note: string | null }) {
  const textRef = useRef<HTMLSpanElement>(null)
  const textId = useId()
  const [overflowing, setOverflowing] = useState(false)
  const [expandedNote, setExpandedNote] = useState<string | null>(null)
  const expanded = Boolean(note && expandedNote === note)

  // biome-ignore lint/correctness/useExhaustiveDependencies: Text changes, expansion, and reparenting into the conditional button all require a fresh measurement and observer.
  useLayoutEffect(() => {
    const text = textRef.current
    if (!text) return
    const measure = () => {
      // Measure two lines even while expanded, without duplicating the note in the DOM.
      const { display, webkitLineClamp } = text.style
      text.style.display = '-webkit-box'
      text.style.webkitLineClamp = '2'
      setOverflowing(text.scrollHeight > text.clientHeight + 1)
      text.style.display = display
      text.style.webkitLineClamp = webkitLineClamp
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(text)
    return () => observer.disconnect()
  }, [note, expanded, overflowing])

  if (!note) return <span className="text-muted-foreground">—</span>
  const text = (
    <span
      ref={textRef}
      id={textId}
      className="line-clamp-2 min-w-0 whitespace-pre-line wrap-anywhere"
      style={expanded ? { WebkitLineClamp: 'unset', display: 'block' } : undefined}
    >
      {note}
    </span>
  )
  if (!overflowing) return text
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={textId}
      aria-label={expanded ? '收起备注' : '展开完整备注'}
      onClick={() => setExpandedNote(expanded ? null : note)}
      className="group/note -mx-2 -my-1 inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-left outline-none hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {text}
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground opacity-30 transition-[opacity,color,rotate,translate] duration-150 group-hover/note:text-accent-muted-foreground group-hover/note:opacity-100 group-focus-visible/note:text-accent-muted-foreground group-focus-visible/note:opacity-100 group-aria-expanded/note:rotate-90 group-aria-expanded/note:opacity-100 motion-safe:group-hover/note:translate-x-0.5 motion-safe:group-focus-visible/note:translate-x-0.5 motion-reduce:transition-none"
      />
    </button>
  )
}

function AuditField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[6rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 whitespace-pre-line wrap-anywhere">{children}</dd>
    </div>
  )
}
