'use client'

import {
  AudioLines,
  ChevronRight,
  Download,
  FolderPlus,
  History,
  Send,
  Volume2,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment, type ReactNode, useEffect, useMemo, useState } from 'react'
import {
  addSelectedWordsToWordbookAction,
  type ContentActionState,
  submitWordRevisionsAction,
} from '@/app/dashboard/actions/content'
import { createBulkTtsJobsAction, replaceTtsAudioAction } from '@/app/dashboard/actions/tts'
import { ActionGroup } from '@/components/action-group'
import { AudioFileMenu } from '@/components/audio-file-menu'
import { BulkConfirmDialog, BulkSelectionActions } from '@/components/bulk-selection'
import {
  type ContentLineSelection,
  contentLineIds,
  pruneSelection,
  selectLine,
  selectWord,
  wordSelectionState,
} from '@/components/content-line-selection'
import { ContentQualityReason } from '@/components/content-quality-report'
import { ContentScopeCell } from '@/components/content-scope-cell'
import { QualityGrade } from '@/components/quality-grade'
import { RevisionStatusBadge } from '@/components/status-badges'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import { useTtsImportUpload } from '@/components/tts-import-upload'
import { replaceKindSelection, TtsReplaceKindFields } from '@/components/tts-replace-kind-fields'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyTitle } from '@/components/ui/empty'
import { RevealTableRow } from '@/components/ui/reveal'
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
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { WordDetailSheet } from '@/components/word-detail-sheet'
import {
  WordContentAudioCell,
  WordGenerationProgressCell,
  type WordGenerationRow,
  wordGenerationRows,
} from '@/components/word-generation-progress'
import { WordPronunciationPlayer } from '@/components/word-pronunciation-player'
import { formatDateTime } from '@/lib/format'
import { adminFetch } from '@/modules/auth/admin-fetch'
import {
  summarizeAudioKinds,
  type TtsContentSlotKey,
} from '@/modules/content/generation/tts-capabilities'
import type { WordbookAssociationOptionDto } from '@/modules/content/generation/wordbook-service'
import type { WordListItem } from '@/modules/content/service'
import type {
  ActiveTtsExecutionPreview,
  WordPronunciationAudio,
} from '@/modules/content/tts/contracts'
import type { TtsBulkExportScope } from '@/modules/content/tts/export-contracts'
import type { AdminTtsBulkExportJob } from '@/modules/content/tts/export-service'
import type { AdminTtsImportJob } from '@/modules/content/tts/import-service'
import type { WordGenerationProgress } from '@/modules/content/word-generation-query'

const fillableTtsStatuses = new Set<WordListItem['latestRevisionTtsStatus']>([
  'missing',
  'stale',
  'failed',
])

export function buildWordbookAssociationItems(wordbooks: WordbookAssociationOptionDto[]) {
  return wordbooks.map((wordbook) => ({
    value: wordbook.id,
    label: `${wordbook.name} · ${wordbook.purposeName}`,
  }))
}

export function WordContentScopeTable({
  wordId,
  rows,
  rememberList,
  returnHref,
  canGenerateTts,
  ttsExecution,
  selection,
}: {
  wordId: string
  rows: WordGenerationRow[]
  rememberList: () => void
  returnHref: string
  canGenerateTts: boolean
  ttsExecution: ActiveTtsExecutionPreview
  /** Lets each content line be chosen for the list's bulk actions. */
  selection?: {
    lemma: string
    chosen: readonly string[]
    disabled: boolean
    onChange: (revisionId: string, checked: boolean) => void
  }
}) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            {selection ? <TableHead className="w-10" /> : null}
            <TableHead>用途 · 主题</TableHead>
            <TableHead>版本</TableHead>
            <TableHead>生成时间</TableHead>
            <TableHead>审核状态</TableHead>
            <TableHead>内容质量等级</TableHead>
            <TableHead>待处理反馈</TableHead>
            <TableHead>生成任务</TableHead>
            <TableHead>音频</TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow
              key={`${row.purposeId}:${row.themeId}`}
              data-state={
                row.content && selection?.chosen.includes(row.content.revisionId)
                  ? 'selected'
                  : undefined
              }
            >
              {selection ? (
                <TableCell>
                  {row.content?.hasContent ? (
                    <Checkbox
                      aria-label={`选择 ${selection.lemma} · ${row.purposeName} · ${row.themeName}`}
                      checked={selection.chosen.includes(row.content.revisionId)}
                      disabled={selection.disabled}
                      onCheckedChange={(checked) =>
                        row.content && selection.onChange(row.content.revisionId, checked)
                      }
                    />
                  ) : null}
                </TableCell>
              ) : null}
              <TableCell>
                <ContentScopeCell
                  scopes={[{ purposeName: row.purposeName, themeName: row.themeName }]}
                />
              </TableCell>
              <TableCell>{row.content ? `v${row.content.revisionNumber}` : '—'}</TableCell>
              <TableCell className="text-muted-foreground tabular-nums">
                {row.content?.hasContent ? (
                  <time
                    className="tabular-nums"
                    dateTime={row.content.revisionCreatedAt.toISOString()}
                  >
                    {formatDateTime(row.content.revisionCreatedAt)}
                  </time>
                ) : (
                  '—'
                )}
              </TableCell>
              <TableCell>
                {row.content ? <RevisionStatusBadge status={row.content.status} /> : '—'}
              </TableCell>
              <TableCell>
                {row.content?.hasContent ? (
                  <span className="inline-flex flex-wrap items-baseline gap-2">
                    <QualityGrade quality={row.content.quality} />
                    <ContentQualityReason
                      wordId={wordId}
                      revisionId={row.content.revisionId}
                      returnTo={returnHref}
                      label={`查看 ${row.purposeName} · ${row.themeName} · v${row.content.revisionNumber} 的质检原因`}
                    />
                  </span>
                ) : (
                  '—'
                )}
              </TableCell>
              <TableCell>
                {row.content?.openReports.latest ? (
                  <Link
                    onClick={rememberList}
                    className="rounded-sm text-accent-strong underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                    href={`/dashboard/words/${wordId}?${new URLSearchParams({ purpose: row.purposeId, theme: row.themeId, revision: row.content.openReports.latest.wordRevisionId, tab: 'questions', question: row.content.openReports.latest.questionKey, returnTo: returnHref })}`}
                  >
                    {row.content.openReports.openCount} 条
                  </Link>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell>
                {row.generation ? (
                  <Link
                    className="rounded-sm text-accent-strong underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
                    href={`/dashboard/tasks?batch=${row.generation.batchId}&focusRun=${row.generation.runId}`}
                  >
                    {
                      {
                        pending: '排队中',
                        running: row.content?.hasContent ? '重新生成中' : '生成中',
                        succeeded: '已生成',
                        failed: row.content?.hasContent ? '重新生成失败' : '生成失败',
                        cancelled: '已取消',
                      }[row.generation.status]
                    }
                  </Link>
                ) : row.content?.hasContent ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  '待生成本主题内容'
                )}
              </TableCell>
              <TableCell>
                <WordContentAudioCell
                  row={row}
                  canGenerateTts={canGenerateTts}
                  ttsExecution={ttsExecution}
                />
              </TableCell>
              <TableCell className="text-right">
                {row.content?.hasContent ? (
                  <Button
                    variant="outline"
                    size="sm"
                    render={
                      <Link
                        onClick={rememberList}
                        href={`/dashboard/words/${wordId}?${new URLSearchParams({ purpose: row.purposeId, theme: row.themeId, revision: row.content.revisionId, returnTo: returnHref })}`}
                      />
                    }
                  >
                    查看内容
                  </Button>
                ) : (
                  '—'
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function WordLibraryTable({
  items,
  wordbooks,
  canManageWordbooks,
  canGenerateTts,
  ttsExecution,
  ttsBulkExports,
  ttsImports,
  bulkExportScope,
  selectedExportLimit,
  canDirectUploadTts,
  purposeSelected,
  canSubmitReview,
  toolbar,
  toolbarActions,
  filterChips,
  emptyState,
  generationProgressByWord = {},
  intendedScopesByWord = {},
  pronunciationByWord = {},
}: {
  pronunciationByWord?: Record<string, WordPronunciationAudio[]>
  intendedScopesByWord?: Record<string, Array<Omit<WordGenerationRow, 'content' | 'generation'>>>
  items: WordListItem[]
  /** Scoped to the selected purpose, or all purposes when no filter is selected. */
  generationProgressByWord?: Record<string, WordGenerationProgress[]>
  wordbooks: WordbookAssociationOptionDto[]
  canManageWordbooks: boolean
  canGenerateTts: boolean
  ttsExecution: ActiveTtsExecutionPreview
  ttsBulkExports: AdminTtsBulkExportJob[]
  ttsImports: AdminTtsImportJob[]
  bulkExportScope: TtsBulkExportScope
  /** Upper bound of one direct export; larger scopes go through the background export. */
  selectedExportLimit: number
  canDirectUploadTts: boolean
  /** Status, questions and audio are per learning purpose; without one the list only summarizes. */
  purposeSelected: boolean
  canSubmitReview: boolean
  toolbar?: ReactNode
  toolbarActions?: ReactNode
  filterChips?: ReactNode
  emptyState?: ReactNode
}) {
  const router = useRouter()
  const importUpload = useTtsImportUpload()
  const [expandedIds, setExpandedIds] = useState<string[]>([])
  const [returnHref, setReturnHref] = useState('/dashboard/words')
  useEffect(() => {
    const current = window.location.pathname + window.location.search
    setReturnHref(current)
    try {
      const stored = JSON.parse(sessionStorage.getItem(`content-list:${current}`) ?? 'null')
      if (stored) {
        setExpandedIds(stored.ids ?? [])
        window.scrollTo(0, stored.scroll ?? 0)
      }
    } catch {}
  }, [])
  function toggleExpanded(id: string) {
    setExpandedIds((ids) => (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]))
  }
  function rememberList() {
    try {
      sessionStorage.setItem(
        `content-list:${returnHref}`,
        JSON.stringify({ ids: expandedIds, scroll: window.scrollY }),
      )
    } catch {}
  }
  const [selection, setSelection] = useState<ContentLineSelection>({})
  const selectedIds = Object.keys(selection)
  const [wordbookId, setWordbookId] = useState<string | null>(null)
  const selectableIds = useMemo(
    () => items.filter((item) => !item.archivedAt).map((item) => item.id),
    [items],
  )
  const wordbookItems = buildWordbookAssociationItems(wordbooks)
  /** The content lines chosen inside a word; bulk actions on content work on these only. */
  const chosenLines = (item: WordListItem) => {
    const chosen = selection[item.id] ?? []
    return item.purposes.filter(
      (content) => content.hasContent && chosen.includes(content.revisionId),
    )
  }
  const chosenSubmitIds = (item: WordListItem) =>
    (selection[item.id] ?? []).filter((id) => item.submittableRevisionIds.includes(id))
  const selectedSubmitRevisionIds = items.flatMap(chosenSubmitIds)
  const selectedContentRevisions = items.flatMap(chosenLines)
  const selectedTtsRevisionIds = selectedContentRevisions
    .filter((revision) => fillableTtsStatuses.has(revision.ttsStatus))
    .map((revision) => revision.revisionId)
  // Audio that already exists is the point of replacing, so no audio status is left out.
  const replaceRevisions = selectedContentRevisions.filter(
    (revision) => revision.audioSlots.length > 0,
  )
  const replaceSummary = summarizeAudioKinds(
    replaceRevisions.map((revision) => revision.audioSlots),
  )
  const [replaceKinds, setReplaceKinds] = useState<TtsContentSlotKey[]>([])
  const replaceSelection = replaceKindSelection(replaceSummary, replaceKinds, ttsExecution)
  const replaceTargetIds = replaceRevisions
    .filter((revision) =>
      revision.audioSlots.some((slot) => replaceSelection.slotKeys.includes(slot.slotKey)),
    )
    .map((revision) => revision.revisionId)
  // The package carries only positions that still need audio, so export takes the same versions.
  const selectedExportRevisionIds = selectedTtsRevisionIds
  const selectedExportOverLimit = selectedExportRevisionIds.length > selectedExportLimit
  const allSelected =
    selectableIds.length > 0 &&
    items.every(
      (item) =>
        item.archivedAt || wordSelectionState(selection, item.id, contentLineIds(item)).checked,
    )
  const someSelected = selectedIds.length > 0 && !allSelected

  useEffect(() => {
    setSelection((current) => pruneSelection(current, items))
  }, [items])

  useEffect(() => {
    if (wordbookId && !wordbooks.some((wordbook) => wordbook.id === wordbookId)) {
      setWordbookId(null)
    }
  }, [wordbooks, wordbookId])

  useEffect(() => {
    if (
      !ttsBulkExports.some((item) => item.status === 'pending' || item.status === 'running') &&
      !items.some((item) =>
        item.purposes.some(
          (purpose) => purpose.ttsStatus === 'pending' || purpose.ttsStatus === 'running',
        ),
      ) &&
      !Object.values(generationProgressByWord).some((purposes) =>
        purposes.some((progress) => progress.status === 'pending' || progress.status === 'running'),
      ) &&
      !ttsImports.some(
        (item) =>
          item.uploadCompletedAt && (item.status === 'pending' || item.status === 'running'),
      )
    ) {
      return
    }
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh()
    }, 2_500)
    return () => window.clearInterval(interval)
  }, [router, ttsBulkExports, ttsImports, items, generationProgressByWord])

  async function downloadSelectedTtsPackage(): Promise<ContentActionState> {
    const response = await adminFetch('/dashboard/tts-packages/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revisionIds: selectedExportRevisionIds }),
    })
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { message?: string } | null
      return { error: payload?.message ?? 'TTS 导出包生成失败' }
    }
    const blob = await response.blob()
    const disposition = response.headers.get('Content-Disposition') ?? ''
    const fileName = disposition.match(/filename="([^"]+)"/u)?.[1] ?? 'contexta-tts-selected.zip'
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName
    anchor.click()
    URL.revokeObjectURL(url)
    return { success: `已导出 ${selectedExportRevisionIds.length} 个内容版本` }
  }

  const selectedItems = items.filter((item) => selectedIds.includes(item.id))
  const asConfirmItems = (list: WordListItem[]) =>
    list.map((item) => ({ id: item.id, label: item.lemma }))
  // Content actions name each chosen line, so a word with several lines shows which are included.
  const chosenLineItems = items.flatMap((item) =>
    chosenLines(item).map((content) => ({
      content,
      confirmItem: {
        id: content.revisionId,
        label: `${item.lemma} · ${content.purposeName} · ${content.themeName}`,
      },
    })),
  )
  const lineConfirmItems = (ids: readonly string[]) =>
    chosenLineItems
      .filter((line) => ids.includes(line.content.revisionId))
      .map((line) => line.confirmItem)
  const replaceRevisionIds = replaceRevisions.map((revision) => revision.revisionId)
  const clearSelection = () => setSelection({})
  const scopeNote = purposeSelected ? null : (
    <p className="text-sm text-muted-foreground">
      未选学习用途，操作包含所选词条在各用途下的最新内容。
    </p>
  )
  const bulkActions =
    selectedIds.length === 0 ? null : (
      <>
        {canManageWordbooks ? (
          <BulkConfirmDialog
            triggerLabel={`加入词本（${selectedIds.length}）`}
            triggerIcon={<FolderPlus aria-hidden="true" data-icon="inline-start" />}
            title={`将 ${selectedIds.length} 个词条加入词本？`}
            description="选择目标词本，所选词条将成为该词本的成员。"
            itemsLabel="涉及词条"
            items={asConfirmItems(selectedItems)}
            confirmLabel="加入词本"
            confirmVariant="default"
            confirmDisabled={!wordbookId}
            loadingLabel="加入中…"
            action={addSelectedWordsToWordbookAction}
            onSuccess={clearSelection}
          >
            {selectedIds.map((id) => (
              <input key={id} type="hidden" name="wordIds" value={id} />
            ))}
            <label htmlFor="target-wordbook" className="block space-y-2">
              <span className="text-sm font-medium">目标词本</span>
              <Select
                name="wordbookId"
                items={wordbookItems}
                value={wordbookId}
                onValueChange={setWordbookId}
                required
              >
                <SelectTrigger id="target-wordbook" className="w-full" aria-label="选择目标词本">
                  <SelectValue placeholder="选择目标词本" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {wordbookItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
            {wordbookItems.length === 0 ? (
              <p className="text-sm text-muted-foreground">没有可加入的词本，请先创建词本。</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                加入后使用目标词本用途和主题下的内容；没有对应内容的词条会作为待生成成员。
              </p>
            )}
          </BulkConfirmDialog>
        ) : null}
        {canGenerateTts ? (
          <>
            <BulkConfirmDialog
              triggerLabel={`补全音频（${selectedTtsRevisionIds.length}）`}
              triggerIcon={<Volume2 aria-hidden="true" data-icon="inline-start" />}
              triggerDisabled={selectedTtsRevisionIds.length === 0}
              title={`补全 ${selectedTtsRevisionIds.length} 个内容版本的音频？`}
              description="补全缺失、失败或文本已变化的音频，保留已有有效音频。"
              itemsLabel="涉及内容"
              items={lineConfirmItems(selectedTtsRevisionIds)}
              confirmLabel="创建音频任务"
              confirmVariant="default"
              confirmDisabled={!ttsExecutionReady(ttsExecution)}
              loadingLabel="正在创建音频任务…"
              action={createBulkTtsJobsAction.bind(null, null)}
              onSuccess={clearSelection}
            >
              {selectedTtsRevisionIds.map((id) => (
                <input key={id} type="hidden" name="revisionIds" value={id} />
              ))}
              {selectedTtsRevisionIds.length < chosenLineItems.length ? (
                <p className="text-sm text-muted-foreground">
                  另有 {chosenLineItems.length - selectedTtsRevisionIds.length}{' '}
                  份内容的音频已齐全，不会处理。
                </p>
              ) : null}
              {scopeNote}
              <TtsExecutionSummary execution={ttsExecution} />
            </BulkConfirmDialog>
            <BulkConfirmDialog
              triggerLabel={`替换音频（${replaceRevisions.length}）`}
              triggerIcon={<AudioLines aria-hidden="true" data-icon="inline-start" />}
              triggerDisabled={replaceRevisions.length === 0}
              title={`替换 ${replaceRevisions.length} 个内容版本的音频？`}
              description="为所选内容版本重新生成所选音频。新音频生成成功后才替换，旧音频记录保留。"
              itemsLabel="涉及内容"
              items={lineConfirmItems(replaceRevisionIds)}
              confirmLabel="确认替换"
              confirmVariant="destructive"
              confirmDisabled={!replaceSelection.ready}
              loadingLabel="正在创建替换任务…"
              action={replaceTtsAudioAction.bind(null, null)}
              onSuccess={clearSelection}
              // Every replacement starts with no kind chosen; the operator picks each one.
              onOpenChange={(open) => open && setReplaceKinds([])}
            >
              {replaceTargetIds.map((id) => (
                <input key={id} type="hidden" name="revisionIds" value={id} />
              ))}
              <TtsReplaceKindFields
                summary={replaceSummary}
                value={replaceKinds}
                onValueChange={setReplaceKinds}
                execution={ttsExecution}
              />
              {scopeNote}
            </BulkConfirmDialog>
            <BulkConfirmDialog
              triggerLabel={`导出所选版本（${selectedExportRevisionIds.length}）`}
              triggerIcon={<Download aria-hidden="true" data-icon="inline-start" />}
              triggerDisabled={selectedExportRevisionIds.length === 0}
              title={`导出 ${selectedExportRevisionIds.length} 个内容版本？`}
              description="导出包只包含仍需补全音频的版本，下载后可在本地生成音频再导入。"
              itemsLabel="涉及内容"
              items={lineConfirmItems(selectedExportRevisionIds)}
              confirmLabel="导出"
              confirmVariant="default"
              confirmDisabled={selectedExportOverLimit}
              loadingLabel="正在导出…"
              onConfirm={downloadSelectedTtsPackage}
              onSuccess={clearSelection}
            >
              {selectedExportOverLimit ? (
                <Alert>
                  <AlertDescription>
                    一次最多导出 {selectedExportLimit}{' '}
                    个版本，请减少选择，或在“音频文件”中导出筛选结果。
                  </AlertDescription>
                </Alert>
              ) : null}
              {scopeNote}
            </BulkConfirmDialog>
          </>
        ) : null}
        {canSubmitReview ? (
          <BulkConfirmDialog
            triggerLabel={`提交审核（${selectedSubmitRevisionIds.length}）`}
            triggerIcon={<Send aria-hidden="true" data-icon="inline-start" />}
            triggerVariant="default"
            triggerDisabled={selectedSubmitRevisionIds.length === 0}
            title={`提交 ${selectedSubmitRevisionIds.length} 个内容版本审核？`}
            description="所选内容版本将进入审核队列。若提交期间有内容状态变化，本次操作不会生效。"
            itemsLabel="涉及内容"
            items={lineConfirmItems(selectedSubmitRevisionIds)}
            confirmLabel="确认提交审核"
            confirmVariant="default"
            loadingLabel="正在提交审核…"
            action={submitWordRevisionsAction}
            onSuccess={clearSelection}
          >
            {selectedSubmitRevisionIds.map((revisionId) => (
              <input key={revisionId} type="hidden" name="revisionIds" value={revisionId} />
            ))}
            {selectedSubmitRevisionIds.length < chosenLineItems.length ? (
              <p className="text-sm text-muted-foreground">
                另有 {chosenLineItems.length - selectedSubmitRevisionIds.length}{' '}
                份内容不是可送审的草稿，不会处理。
              </p>
            ) : null}
            {scopeNote}
          </BulkConfirmDialog>
        ) : null}
      </>
    )

  function toggleAll(checked: boolean) {
    setSelection(
      checked
        ? Object.fromEntries(
            items.filter((item) => !item.archivedAt).map((item) => [item.id, contentLineIds(item)]),
          )
        : {},
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-8 gap-y-5">
        {toolbar}
        <ActionGroup
          data-slot="word-library-actions"
          className="ml-auto min-h-11 md:min-h-8 pointer-coarse:min-h-11"
          secondary={
            <>
              {canManageWordbooks || canGenerateTts ? (
                <BulkSelectionActions
                  count={selectedIds.length}
                  unit="个词条"
                  onClear={clearSelection}
                >
                  {bulkActions}
                </BulkSelectionActions>
              ) : null}
              {canGenerateTts ? (
                <>
                  <AudioFileMenu
                    bulkExportScope={bulkExportScope}
                    canImport={canDirectUploadTts}
                    importUpload={importUpload}
                  />
                  <WordDetailSheet
                    title="配音包记录"
                    trigger={
                      <Button variant="outline">
                        <History aria-hidden="true" data-icon="inline-start" />
                        配音包记录
                      </Button>
                    }
                  >
                    {canGenerateTts && ttsBulkExports.length > 0 ? (
                      <div className="flex flex-col gap-3 rounded-lg border p-4 text-sm text-muted-foreground">
                        <span className="font-medium text-foreground">TTS 批量导出任务</span>
                        {ttsBulkExports.map((item) => (
                          <span key={item.jobId} className="flex flex-wrap items-center gap-2">
                            <span>
                              {item.status === 'succeeded'
                                ? `已完成 · ${item.revisionCount} 个版本 / ${item.itemCount} 项`
                                : item.status === 'failed'
                                  ? `失败 · ${item.lastError ?? '导出包生成失败'}`
                                  : item.status === 'cancelled'
                                    ? '已取消'
                                    : '处理中'}
                            </span>
                            {item.downloadPath ? (
                              <Button
                                variant="link"
                                size="xs"
                                render={<a href={item.downloadPath} />}
                              >
                                下载
                              </Button>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {canGenerateTts && (ttsImports.length > 0 || importUpload.uploading) ? (
                      <div className="flex flex-col gap-3 rounded-lg border p-4 text-sm text-muted-foreground">
                        <span className="font-medium text-foreground">配音包导入</span>
                        {importUpload.uploading ? (
                          <span role="status">
                            {importUpload.progress === null
                              ? '准备上传…'
                              : `上传中 · ${importUpload.progress}%`}
                          </span>
                        ) : null}
                        {ttsImports
                          .filter(({ jobId }) => jobId !== importUpload.activeJobId)
                          .map((item) => (
                            <span key={item.jobId} className="flex flex-wrap items-center gap-2">
                              {item.status === 'cancelled'
                                ? '已取消'
                                : item.status === 'failed'
                                  ? `失败 · ${item.lastError ?? '配音包校验失败'}`
                                  : !item.uploadCompletedAt
                                    ? `待续传 · ${Math.floor((item.receivedBytes / item.byteSize) * 100)}%`
                                    : item.status === 'succeeded'
                                      ? `已完成 · 成功 ${item.succeededCount}，拒绝 ${item.rejectedCount}，失败 ${item.failedCount}`
                                      : item.itemCount
                                        ? `导入中 · ${item.succeededCount + item.rejectedCount + item.failedCount} / ${item.itemCount}`
                                        : '等待校验配音包'}
                            </span>
                          ))}
                      </div>
                    ) : null}

                    {ttsBulkExports.length === 0 &&
                    ttsImports.length === 0 &&
                    !importUpload.uploading ? (
                      <p className="text-sm text-muted-foreground">暂无导入或批量导出记录。</p>
                    ) : null}
                  </WordDetailSheet>
                </>
              ) : null}
            </>
          }
          primary={toolbarActions}
        />
      </div>
      {filterChips}
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              {canManageWordbooks || canGenerateTts ? (
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="选择当前页全部可用词条"
                    checked={allSelected}
                    indeterminate={someSelected}
                    disabled={selectableIds.length === 0}
                    onCheckedChange={toggleAll}
                  />
                </TableHead>
              ) : null}
              <TableHead>单词</TableHead>
              <TableHead>发音</TableHead>
              <TableHead>内容</TableHead>
              <TableHead>生成概况</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={canManageWordbooks || canGenerateTts ? 7 : 6}
                  className="h-64 whitespace-normal"
                >
                  {emptyState ?? (
                    <Empty>
                      <EmptyTitle>暂无词条</EmptyTitle>
                    </Empty>
                  )}
                </TableCell>
              </TableRow>
            ) : null}
            {items.map((word) => {
              const rows = wordGenerationRows(
                word,
                generationProgressByWord[word.id] ?? [],
                false,
                intendedScopesByWord[word.id] ?? [],
              )
              const latestContent = rows
                .filter((row) => row.content?.hasContent)
                .sort(
                  (a, b) =>
                    new Date(b.content?.revisionCreatedAt ?? 0).getTime() -
                    new Date(a.content?.revisionCreatedAt ?? 0).getTime(),
                )[0]
              const defaultScope =
                latestContent ??
                (bulkExportScope.kind === 'word_filter' &&
                (bulkExportScope.purposeId || bulkExportScope.themeId)
                  ? rows[0]
                  : undefined)
              const detailParams = new URLSearchParams({ returnTo: returnHref })
              if (defaultScope) {
                detailParams.set('purpose', defaultScope.purposeId)
                detailParams.set('theme', defaultScope.themeId)
              }
              if (latestContent?.content)
                detailParams.set('revision', latestContent.content.revisionId)
              const detailHref = `/dashboard/words/${word.id}?${detailParams}`
              const expanded = expandedIds.includes(word.id)
              const lineIds = contentLineIds(word)
              const wordState = wordSelectionState(selection, word.id, lineIds)
              return (
                <Fragment key={word.id}>
                  <TableRow data-state={selection[word.id] ? 'selected' : undefined}>
                    {canManageWordbooks || canGenerateTts ? (
                      <TableCell>
                        <Checkbox
                          name="wordIds"
                          value={word.id}
                          aria-label={`选择 ${word.lemma}`}
                          checked={wordState.checked}
                          indeterminate={wordState.indeterminate}
                          onCheckedChange={(checked) =>
                            setSelection((current) =>
                              selectWord(current, word.id, lineIds, checked),
                            )
                          }
                          disabled={Boolean(word.archivedAt)}
                        />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <Link
                        href={detailHref}
                        onClick={rememberList}
                        lang="en"
                        className="ctxa-type-word text-base font-medium underline-offset-4 hover:underline"
                      >
                        {word.lemma}
                      </Link>
                      {word.archivedAt ? (
                        <span className="ml-2 text-xs text-muted-foreground">已归档</span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <WordPronunciationPlayer
                        lemma={word.lemma}
                        audio={pronunciationByWord[word.id]}
                      />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-controls={`scopes-${word.id}`}
                        aria-label={`${expanded ? '折叠' : '展开'} ${word.lemma} 的内容`}
                        onClick={() => toggleExpanded(word.id)}
                        className="group/content -mx-2 -my-1 inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium outline-none hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        {rows.length} 份内容
                        <ChevronRight
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground opacity-30 transition-[opacity,color,rotate,translate] duration-150 group-hover/content:text-accent-muted-foreground group-hover/content:opacity-100 group-focus-visible/content:text-accent-muted-foreground group-focus-visible/content:opacity-100 group-aria-expanded/content:rotate-90 group-aria-expanded/content:opacity-100 motion-safe:group-hover/content:translate-x-0.5 motion-safe:group-focus-visible/content:translate-x-0.5 motion-reduce:transition-none"
                        />
                      </button>
                    </TableCell>
                    <TableCell>
                      <WordGenerationProgressCell
                        word={word}
                        progress={generationProgressByWord[word.id] ?? []}
                        purposeSelected={false}
                        intendedScopes={intendedScopesByWord[word.id]}
                        canGenerateTts={canGenerateTts}
                        ttsExecution={ttsExecution}
                        onExpand={() => toggleExpanded(word.id)}
                      />
                    </TableCell>
                    <TableCell className="text-muted-foreground tabular-nums">
                      {formatDateTime(word.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`查看 ${word.lemma} 的内容`}
                        render={<Link href={detailHref} onClick={rememberList} />}
                      >
                        查看
                      </Button>
                    </TableCell>
                  </TableRow>
                  <RevealTableRow
                    open={expanded}
                    colSpan={canManageWordbooks || canGenerateTts ? 7 : 6}
                    className="bg-muted/30 p-4"
                    id={`scopes-${word.id}`}
                  >
                    {rows.length ? (
                      <WordContentScopeTable
                        wordId={word.id}
                        rows={rows}
                        rememberList={rememberList}
                        returnHref={returnHref}
                        canGenerateTts={canGenerateTts && !word.archivedAt}
                        ttsExecution={ttsExecution}
                        selection={
                          canManageWordbooks || canGenerateTts
                            ? {
                                lemma: word.lemma,
                                chosen: selection[word.id] ?? [],
                                disabled: Boolean(word.archivedAt),
                                onChange: (revisionId, checked) =>
                                  setSelection((current) =>
                                    selectLine(current, word.id, revisionId, checked),
                                  ),
                              }
                            : undefined
                        }
                      />
                    ) : (
                      <Empty>
                        <EmptyTitle>暂无内容</EmptyTitle>
                      </Empty>
                    )}
                  </RevealTableRow>
                </Fragment>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
