'use client'

import { AudioLines, Check, Plus, RefreshCw, Search, Send, Undo2, Volume2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'
import {
  approveWordbookRevisionsAction,
  returnWordRevisionsAction,
  setWordbookMemberArchivedAction,
  submitWordbookRevisionsAction,
} from '@/app/dashboard/actions/content'
import { createBulkTtsJobsAction, replaceTtsAudioAction } from '@/app/dashboard/actions/tts'
import { AlertConfirmButton } from '@/components/action-buttons'
import { ActionGroup } from '@/components/action-group'
import { BulkConfirmDialog, BulkSelectionActions } from '@/components/bulk-selection'
import { FilterForm } from '@/components/filter-form'
import { PaginationBar } from '@/components/pagination-bar'
import { PendingPanelSkeleton, usePendingTabs } from '@/components/pending-navigation'
import { RevisionStatusBadge, TaskRevisionBadge } from '@/components/status-badges'
import { TtsBatchGenerationButton } from '@/components/tts-batch-generation-button'
import { TtsExecutionSummary, ttsExecutionReady } from '@/components/tts-execution-summary'
import { replaceKindSelection, TtsReplaceKindFields } from '@/components/tts-replace-kind-fields'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useRefreshWhileActive } from '@/components/use-refresh-while-active'
import { WordPronunciationPlayer } from '@/components/word-pronunciation-player'
import { WordbookGenerationButton } from '@/components/wordbook-generation-button'
import { formatDateTime } from '@/lib/format'
import {
  summarizeAudioKinds,
  type TtsAccentRequirement,
  type TtsAudioSlot,
  type TtsContentSlotKey,
} from '@/modules/content/generation/tts-capabilities'
import {
  selectWordbookGeneration,
  WORDBOOK_GENERATION_LIMIT,
  type WordbookGenerationPreview,
} from '@/modules/content/generation/wordbook-generation-handoff'
import type { WordbookMemberDto } from '@/modules/content/generation/wordbook-service'
import type { MemberAudioStatus } from '@/modules/content/release/publish-plan'
import type {
  ActiveTtsExecutionPreview,
  WordPronunciationAudio,
} from '@/modules/content/tts/contracts'

export type WordbookMemberSegment = 'all' | 'unready' | 'review' | 'pending' | 'published' | 'audio'

/** A member learners can read now (with its published revision), or one the next release adds. */
export type WordbookMemberPublish =
  | { state: 'published'; revisionNumber: number }
  | { state: 'pending' }

export type WordbookMemberRow = WordbookMemberDto & {
  generationPending?: boolean
  audio: MemberAudioStatus
  audioGaps: number
  audioGapAccents: TtsAccentRequirement[]
  /** Kinds of audio the latest revision needs; any of them can be replaced. */
  audioSlots: TtsAudioSlot[]
  publish: WordbookMemberPublish | null
  pronunciation?: WordPronunciationAudio[]
}

const reviewBlockLabels: Record<
  Exclude<WordbookMemberDto['reviewBlockReason'], 'not_draft' | null>,
  string
> = {
  wordbook_archived: '词本已归档',
  member_archived: '已从词本移除',
  word_archived: '词条已归档',
  no_revision: '尚无内容版本',
  no_generated_content: '尚无生成内容',
}

function contentStatus(member: WordbookMemberRow) {
  if (member.generationPending)
    return (
      <Badge variant="status">
        <BadgeDot tone="accent" active />
        <BadgeLabel>生成中</BadgeLabel>
      </Badge>
    )
  if (!member.latestRevision)
    return (
      <Badge variant="status">
        <BadgeDot />
        <BadgeLabel>未生成</BadgeLabel>
      </Badge>
    )
  const reason = member.reviewBlockReason
  return (
    <div className="flex flex-col items-start gap-1">
      <RevisionStatusBadge status={member.latestRevision.status} />
      {reason && reason !== 'not_draft' ? (
        <span className="text-sm text-muted-foreground">{reviewBlockLabels[reason]}</span>
      ) : null}
    </div>
  )
}

/** The published revision sits beside the latest one on the word, so the gap needs no words. */
function publishStatus(member: WordbookMemberRow) {
  if (!member.publish) return <span className="text-muted-foreground">—</span>
  const published = member.publish.state === 'published'
  return (
    <Badge variant="status">
      <BadgeDot tone={published ? 'success' : 'accent'} />
      <BadgeLabel className="tabular-nums">
        {member.publish.state === 'published'
          ? `v${member.publish.revisionNumber} 已发布`
          : '待发布'}
      </BadgeLabel>
    </Badge>
  )
}

function audioStatus(member: WordbookMemberRow) {
  if (member.audio === 'ready') {
    return (
      <Badge variant="status">
        <BadgeDot tone="success" />
        <BadgeLabel>齐全</BadgeLabel>
      </Badge>
    )
  }
  if (member.audio === 'not_required') return <span className="text-muted-foreground">—</span>
  return (
    <Badge variant="status">
      <BadgeDot
        tone={member.audio === 'missing' || member.audio === 'stale' ? 'warning' : 'destructive'}
      />
      <BadgeLabel>
        {member.audio === 'missing'
          ? `缺 ${member.audioGaps} 段`
          : member.audio === 'stale'
            ? '需重新生成'
            : '文件异常'}
      </BadgeLabel>
    </Badge>
  )
}

export function WordbookMemberTable({
  wordbookId,
  purposeId,
  themeId,
  wordbookArchived,
  members,
  memberPage,
  memberPageSize,
  memberTotal,
  segment,
  query,
  counts,
  canSubmitReview,
  canApprove,
  canManageMembers,
  ttsExecution,
  activeWork,
  generationPreview,
}: {
  wordbookId: string
  /** The wordbook's purpose and theme: a word's content here is the version line of this scope. */
  purposeId: string
  themeId: string
  wordbookArchived: boolean
  members: WordbookMemberRow[]
  memberPage: number
  memberPageSize: number
  memberTotal: number
  segment: WordbookMemberSegment
  query: string
  /** Counts over every member of the wordbook, independent of search and paging. */
  counts: {
    members: number
    inReview: number
    add: number
    update: number
    published: number
    audioGaps: number
  }
  canSubmitReview: boolean
  /** Approvers approve here directly (ADR 0106); drafts are submitted on the way. */
  canApprove: boolean
  canManageMembers: boolean
  ttsExecution: ActiveTtsExecutionPreview
  /** Text generation or audio for the members is queued or running; the page refreshes itself. */
  activeWork: boolean
  generationPreview: WordbookGenerationPreview
}) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [refreshing, startRefresh] = useTransition()
  const segmentTabs = usePendingTabs(segment)
  const selectionScope = `${segment}:${query}`
  const previousScope = useRef(selectionScope)
  useRefreshWhileActive(activeWork && !confirming)
  const approveHere = canApprove && !wordbookArchived
  // Approvers get one "批准" action instead of submitting to themselves.
  const canSubmit = canSubmitReview && !approveHere && !wordbookArchived
  const canGenerateAudio = canManageMembers && !wordbookArchived
  const canGenerateContent = canManageMembers && !wordbookArchived
  const selectable = useMemo(() => {
    const result = new Map<
      string,
      {
        revisionId: string | null
        submit: boolean
        approve: boolean
        return: boolean
        audio: boolean
        replace: boolean
        generate: boolean
        accents: TtsAccentRequirement[]
        audioSlots: TtsAudioSlot[]
      }
    >()
    for (const member of members) {
      if (member.generationPending) continue
      const revisionId = member.latestRevision?.id ?? null
      const submit = Boolean(revisionId) && canSubmit && member.reviewBlockReason === null
      const approve =
        Boolean(revisionId) &&
        approveHere &&
        (member.reviewBlockReason === null ||
          (member.reviewBlockReason === 'not_draft' &&
            member.latestRevision?.status === 'in_review'))
      const returnable =
        Boolean(revisionId) && approveHere && member.latestRevision?.status === 'in_review'
      const audio = Boolean(revisionId) && canGenerateAudio && member.audioGaps > 0
      const replace = Boolean(revisionId) && canGenerateAudio && member.audioSlots.length > 0
      const generate =
        canGenerateContent && !revisionId && member.reviewBlockReason === 'no_revision'
      if (submit || approve || returnable || audio || replace || generate) {
        result.set(member.id, {
          revisionId,
          submit,
          approve,
          return: returnable,
          audio,
          replace,
          generate,
          accents: member.audioGapAccents,
          audioSlots: member.audioSlots,
        })
      }
    }
    return result
  }, [members, canSubmit, approveHere, canGenerateAudio, canGenerateContent])
  const selectedMembers = members.filter(
    (member) => selectedIds.includes(member.id) && selectable.has(member.id),
  )
  const selected = selectedMembers.flatMap((member) => {
    const item = selectable.get(member.id)
    return item
      ? [{ ...item, wordId: member.wordId, lemma: member.lemma, memberId: member.id }]
      : []
  })
  const submitSelected = selected.filter(
    (item): item is typeof item & { revisionId: string } => item.submit && item.revisionId !== null,
  )
  const approveSelected = selected.filter(
    (item): item is typeof item & { revisionId: string } =>
      item.approve && item.revisionId !== null,
  )
  const returnSelected = selected.filter(
    (item): item is typeof item & { revisionId: string } => item.return && item.revisionId !== null,
  )
  const returnNoteId = useId()
  const audioSelected = selected.filter(
    (item): item is typeof item & { revisionId: string } => item.audio && item.revisionId !== null,
  )
  const replaceSelected = selected.filter(
    (item): item is typeof item & { revisionId: string } =>
      item.replace && item.revisionId !== null,
  )
  const replaceSummary = summarizeAudioKinds(replaceSelected.map((item) => item.audioSlots))
  const [replaceKinds, setReplaceKinds] = useState<TtsContentSlotKey[]>([])
  const replaceSelection = replaceKindSelection(replaceSummary, replaceKinds, ttsExecution)
  const replaceTargets = replaceSelected.filter((item) =>
    item.audioSlots.some((slot) => replaceSelection.slotKeys.includes(slot.slotKey)),
  )
  const generationSelected = selected.map((item) => ({
    wordId: item.wordId,
    lemma: item.lemma,
    eligible: item.generate,
  }))
  const generationSelection = selectWordbookGeneration(
    generationPreview,
    generationSelected,
    wordbookArchived,
  )
  const audioAccents = [...new Set(audioSelected.flatMap((item) => item.accents))]
  const allSelected = selectable.size > 0 && selected.length === selectable.size
  const someSelected = selected.length > 0 && !allSelected
  const asConfirmItems = (items: typeof selected) =>
    items.map((item) => ({ id: item.memberId, label: item.lemma }))
  const clearSelection = () => setSelectedIds([])

  // A new search or segment starts a new selection.
  useEffect(() => {
    if (previousScope.current === selectionScope) return
    previousScope.current = selectionScope
    setSelectedIds([])
  }, [selectionScope])

  useEffect(() => {
    setSelectedIds((current) => current.filter((id) => selectable.has(id)))
  }, [selectable])

  function toggleMember(memberId: string, checked: boolean) {
    setSelectedIds((current) =>
      checked
        ? current.includes(memberId)
          ? current
          : [...current, memberId]
        : current.filter((id) => id !== memberId),
    )
  }

  function href(changes: Record<string, string | null>): string {
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    if (segment !== 'all') params.set('segment', segment)
    for (const [name, value] of Object.entries(changes)) {
      if (value) params.set(name, value)
      else params.delete(name)
    }
    return params.size ? `?${params}` : '?'
  }

  const segments: Array<{ value: WordbookMemberSegment; label: string; count: number }> = [
    { value: 'all', label: '全部', count: counts.members },
    { value: 'unready', label: '未生成', count: generationPreview.unreadyWordIds.length },
    { value: 'review', label: '待审核', count: counts.inReview },
    { value: 'pending', label: '待发布', count: counts.add + counts.update },
    { value: 'published', label: '已发布', count: counts.published },
    { value: 'audio', label: '音频不齐', count: counts.audioGaps },
  ]
  const filtered = Boolean(query) || segment !== 'all'

  // One fixed toolbar: selecting words only adds the bulk actions in front of its own actions.
  const toolbar = (
    <div className="flex min-h-9 flex-wrap items-center gap-x-8 gap-y-5">
      {counts.members > 0 ? (
        <div className="max-w-full shrink-0 overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden">
          <TabsList
            variant="line"
            motion="slide"
            aria-label="按状态筛选词条"
            activateOnFocus={false}
            className="gap-4 px-0"
          >
            {segments.map((item) => (
              <TabsTrigger
                key={item.value}
                value={item.value}
                nativeButton={false}
                className="tabular-nums"
                render={
                  <Link
                    href={href({
                      segment: item.value === 'all' ? null : item.value,
                      page: null,
                    })}
                    scroll={false}
                    onClick={segmentTabs.linkClick(
                      item.value,
                      href({ segment: item.value === 'all' ? null : item.value, page: null }),
                    )}
                  />
                }
              >
                {item.label} {item.count}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      ) : null}
      <ActionGroup
        className="ml-auto w-full md:w-auto"
        secondary={
          <BulkSelectionActions count={selected.length} unit="个词条" onClear={clearSelection}>
            {canGenerateAudio ? (
              <BulkConfirmDialog
                triggerLabel={`补全音频（${audioSelected.length}）`}
                triggerIcon={<Volume2 aria-hidden="true" data-icon="inline-start" />}
                triggerDisabled={audioSelected.length === 0}
                title={`补全 ${audioSelected.length} 个词条的音频？`}
                description="补全缺失、失败或文本已变化的音频，保留已有有效音频。"
                itemsLabel="涉及词条"
                items={asConfirmItems(audioSelected)}
                confirmLabel="创建音频任务"
                confirmVariant="default"
                confirmDisabled={!ttsExecutionReady(ttsExecution, audioAccents)}
                loadingLabel="正在创建音频任务…"
                action={createBulkTtsJobsAction.bind(null, wordbookId)}
                onSuccess={clearSelection}
                onOpenChange={setConfirming}
              >
                {audioSelected.map((item) => (
                  <input
                    key={item.revisionId}
                    type="hidden"
                    name="revisionIds"
                    value={item.revisionId}
                  />
                ))}
                {audioSelected.length < selected.length ? (
                  <p className="text-sm text-muted-foreground">
                    另有 {selected.length - audioSelected.length} 个词条的音频已齐全，不会处理。
                  </p>
                ) : null}
                <TtsExecutionSummary execution={ttsExecution} requiredAccents={audioAccents} />
              </BulkConfirmDialog>
            ) : null}
            {canGenerateAudio ? (
              <BulkConfirmDialog
                triggerLabel={`替换音频（${replaceSelected.length}）`}
                triggerIcon={<AudioLines aria-hidden="true" data-icon="inline-start" />}
                triggerDisabled={replaceSelected.length === 0}
                title={`替换 ${replaceSelected.length} 个词条的音频？`}
                description="为所选词条的当前内容版本重新生成所选音频。新音频生成成功后才替换，旧音频记录保留。"
                itemsLabel="涉及词条"
                items={asConfirmItems(replaceSelected)}
                confirmLabel="确认替换"
                confirmVariant="destructive"
                confirmDisabled={!replaceSelection.ready}
                loadingLabel="正在创建替换任务…"
                action={replaceTtsAudioAction.bind(null, wordbookId)}
                onSuccess={clearSelection}
                onOpenChange={(open) => {
                  // Every replacement starts with no kind chosen; the operator picks each one.
                  if (open) setReplaceKinds([])
                  setConfirming(open)
                }}
              >
                {replaceTargets.map((item) => (
                  <input
                    key={item.revisionId}
                    type="hidden"
                    name="revisionIds"
                    value={item.revisionId}
                  />
                ))}
                <TtsReplaceKindFields
                  summary={replaceSummary}
                  value={replaceKinds}
                  onValueChange={setReplaceKinds}
                  execution={ttsExecution}
                />
              </BulkConfirmDialog>
            ) : null}
            {canSubmit ? (
              <BulkConfirmDialog
                triggerLabel={`提交审核（${submitSelected.length}）`}
                triggerIcon={<Send aria-hidden="true" data-icon="inline-start" />}
                triggerVariant="default"
                triggerDisabled={submitSelected.length === 0}
                title={`提交 ${submitSelected.length} 个内容版本审核？`}
                description="所选内容版本将进入审核队列。若提交期间有内容状态变化，本次操作不会生效。"
                itemsLabel="涉及词条"
                items={asConfirmItems(submitSelected)}
                confirmLabel="确认提交审核"
                confirmVariant="default"
                loadingLabel="正在提交审核…"
                action={submitWordbookRevisionsAction.bind(null, wordbookId)}
                onSuccess={clearSelection}
                onOpenChange={setConfirming}
              >
                {submitSelected.map((item) => (
                  <input
                    key={item.revisionId}
                    type="hidden"
                    name="revisionIds"
                    value={item.revisionId}
                  />
                ))}
                {submitSelected.length < selected.length ? (
                  <p className="text-sm text-muted-foreground">
                    另有 {selected.length - submitSelected.length}{' '}
                    个词条没有可送审的草稿，不会处理。
                  </p>
                ) : null}
              </BulkConfirmDialog>
            ) : null}
            {approveHere ? (
              <BulkConfirmDialog
                triggerLabel={`批准（${approveSelected.length}）`}
                triggerIcon={<Check aria-hidden="true" data-icon="inline-start" />}
                triggerVariant="default"
                triggerDisabled={approveSelected.length === 0}
                title={`批准 ${approveSelected.length} 个词条的内容？`}
                description="批准后内容冻结，发布新版本后才会提供给学习端。草稿会先提交审核再批准；有任一版本未通过检查时，本次都不会生效。"
                itemsLabel="涉及词条"
                items={asConfirmItems(approveSelected)}
                confirmLabel="确认批准"
                confirmVariant="default"
                loadingLabel="正在批准…"
                action={approveWordbookRevisionsAction.bind(null, wordbookId)}
                onSuccess={clearSelection}
                onOpenChange={setConfirming}
              >
                {approveSelected.map((item) => (
                  <input
                    key={item.revisionId}
                    type="hidden"
                    name="revisionIds"
                    value={item.revisionId}
                  />
                ))}
                {approveSelected.length < selected.length ? (
                  <p className="text-sm text-muted-foreground">
                    另有 {selected.length - approveSelected.length}{' '}
                    个词条没有待批准的内容，不会处理。
                  </p>
                ) : null}
              </BulkConfirmDialog>
            ) : null}
            {returnSelected.length > 0 ? (
              <BulkConfirmDialog
                triggerLabel={`退回草稿（${returnSelected.length}）`}
                triggerVariant="destructive"
                triggerIcon={<Undo2 aria-hidden="true" data-icon="inline-start" />}
                title={`退回 ${returnSelected.length} 个词条的内容？`}
                description="退回后这些内容版本会回到草稿状态。"
                itemsLabel="涉及词条"
                items={asConfirmItems(returnSelected)}
                confirmLabel="确认退回"
                confirmVariant="destructive"
                loadingLabel="正在退回…"
                action={returnWordRevisionsAction.bind(null, wordbookId)}
                onSuccess={clearSelection}
                onOpenChange={setConfirming}
              >
                {returnSelected.map((item) => (
                  <input
                    key={item.revisionId}
                    type="hidden"
                    name="revisionIds"
                    value={item.revisionId}
                  />
                ))}
                {returnSelected.length < selected.length ? (
                  <p className="text-sm text-muted-foreground">
                    另有 {selected.length - returnSelected.length} 个词条不在审核中，不会处理。
                  </p>
                ) : null}
                <div className="flex flex-col gap-2">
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
            ) : null}
          </BulkSelectionActions>
        }
        primary={
          <>
            {canManageMembers ? (
              <WordbookGenerationButton
                wordbookId={wordbookId}
                archived={wordbookArchived}
                preview={generationPreview}
                selected={generationSelected}
                onOpenChange={setConfirming}
              />
            ) : null}
            <LoadingButton
              variant="outline"
              loading={refreshing}
              loadingLabel="正在刷新词本词条…"
              onClick={() => startRefresh(() => router.refresh())}
            >
              <RefreshCw aria-hidden="true" data-icon="inline-start" />
              刷新
            </LoadingButton>
            {canManageMembers && !wordbookArchived ? (
              <Button variant="outline" render={<Link href={href({ add: '1' })} scroll={false} />}>
                <Plus aria-hidden="true" data-icon="inline-start" />
                添加词条
              </Button>
            ) : null}
            {counts.members > 0 ? (
              <FilterForm key={selectionScope} aria-label="搜索词本词条" className="w-full md:w-56">
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    name="q"
                    defaultValue={query}
                    placeholder="搜索词条，多个用逗号分隔"
                    aria-label="搜索词本词条"
                  />
                </InputGroup>
              </FilterForm>
            ) : null}
          </>
        }
      />
    </div>
  )

  return (
    <Tabs
      value={segmentTabs.tab}
      render={<section id="wordbook-members" />}
      className="min-w-0 gap-3"
    >
      {toolbar}
      {canManageMembers && generationSelection.words.length > WORDBOOK_GENERATION_LIMIT ? (
        <p role="status" className="text-sm text-muted-foreground">
          {generationSelection.disabledReason}
        </p>
      ) : null}
      <TabsContent
        value={segmentTabs.tab}
        motion="slide"
        aria-label="词本词条"
        className="flex min-w-0 flex-col gap-3"
      >
        {segmentTabs.switching ? (
          <PendingPanelSkeleton />
        ) : members.length === 0 ? (
          <Empty className="border">
            {filtered ? (
              <>
                <EmptyTitle>没有符合条件的词条</EmptyTitle>
                <EmptyDescription>换一个状态或搜索词后重试。</EmptyDescription>
              </>
            ) : (
              <>
                <EmptyTitle>词本中还没有词条</EmptyTitle>
                <EmptyDescription>
                  {wordbookArchived
                    ? '词本已归档，恢复后才能添加词条。'
                    : '点击“添加词条”搜索并加入词条。'}
                </EmptyDescription>
              </>
            )}
          </Empty>
        ) : (
          <>
            <div className="rounded-lg border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    {canSubmit || canGenerateAudio ? (
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label="选择当前页全部可操作词条"
                          checked={allSelected}
                          indeterminate={someSelected}
                          disabled={selectable.size === 0}
                          onCheckedChange={(checked) =>
                            setSelectedIds(checked ? [...selectable.keys()] : [])
                          }
                        />
                      </TableHead>
                    ) : null}
                    <TableHead>单词</TableHead>
                    <TableHead>发音</TableHead>
                    <TableHead>内容状态</TableHead>
                    <TableHead>发布</TableHead>
                    <TableHead>音频</TableHead>
                    <TableHead>更新时间</TableHead>
                    {canManageMembers ? <TableHead className="text-right">操作</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((member) => {
                    const isSelected = selectedIds.includes(member.id)
                    const revisionId = member.latestRevision?.id
                    return (
                      <TableRow key={member.id} data-state={isSelected ? 'selected' : undefined}>
                        {canSubmit || canGenerateAudio ? (
                          <TableCell>
                            <Checkbox
                              aria-label={`选择 ${member.lemma}`}
                              checked={isSelected}
                              disabled={!selectable.has(member.id)}
                              onCheckedChange={(checked) => toggleMember(member.id, checked)}
                            />
                          </TableCell>
                        ) : null}
                        <TableCell lang="en" className="ctxa-type-word font-medium">
                          {/* Only this wordbook's content is shown; a word without it has nothing to open yet. */}
                          {member.latestRevision ? (
                            <span className="inline-flex flex-wrap items-center gap-2">
                              <Link
                                href={`/dashboard/words/${member.wordId}?purpose=${purposeId}&theme=${themeId}&revision=${member.latestRevision.id}`}
                                className="underline-offset-4 hover:underline"
                              >
                                {member.lemma}
                              </Link>
                              <TaskRevisionBadge
                                revisionNumber={member.latestRevision.revisionNumber}
                              />
                            </span>
                          ) : (
                            member.lemma
                          )}
                        </TableCell>
                        <TableCell>
                          <WordPronunciationPlayer
                            lemma={member.lemma}
                            audio={member.pronunciation}
                          />
                        </TableCell>
                        <TableCell>{contentStatus(member)}</TableCell>
                        <TableCell>{publishStatus(member)}</TableCell>
                        <TableCell>{audioStatus(member)}</TableCell>
                        <TableCell className="text-muted-foreground tabular-nums">
                          {formatDateTime(member.updatedAt)}
                        </TableCell>
                        {canManageMembers ? (
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-2">
                              {canGenerateAudio && member.audioGaps > 0 && revisionId ? (
                                <TtsBatchGenerationButton
                                  revisionIds={[revisionId]}
                                  triggerLabel="补全音频"
                                  requiredAccents={member.audioGapAccents}
                                  execution={ttsExecution}
                                />
                              ) : null}
                              <AlertConfirmButton
                                action={setWordbookMemberArchivedAction.bind(
                                  null,
                                  wordbookId,
                                  member.id,
                                  true,
                                )}
                                triggerLabel="移除"
                                title={`从词本移除 ${member.lemma}？`}
                                description="词条和它的内容仍会保留，之后可以通过“添加词条”重新加入。已发布的词条要到下次发布后才不再提供给学习端。"
                                confirmLabel="确认移除"
                                triggerVariant="destructive"
                                confirmVariant="destructive"
                              />
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
            <PaginationBar
              page={memberPage}
              pageSize={memberPageSize}
              total={memberTotal}
              hrefForPage={(page) => `${href({ page: String(page) })}#wordbook-members`}
              label="词本成员分页"
              unit="个词条"
              scroll={false}
            />
          </>
        )}
      </TabsContent>
    </Tabs>
  )
}
