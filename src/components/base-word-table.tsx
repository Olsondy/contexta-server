'use client'

import { Archive, ChevronRight, Pencil, Sparkles } from 'lucide-react'
import Link from 'next/link'
import { type ReactNode, useState } from 'react'
import {
  adoptLearningPrioritySuggestionsAction,
  archiveWordsAction,
  setWordArchivedAction,
  setWordsLearningPriorityAction,
} from '@/app/dashboard/actions/content'
import { AlertConfirmButton } from '@/components/action-buttons'
import { ActionGroup } from '@/components/action-group'
import { BulkConfirmDialog, BulkSelectionActions } from '@/components/bulk-selection'
import { LearningPriorityDialog } from '@/components/learning-priority-dialog'
import { PriorityFields, PriorityLevelText } from '@/components/learning-priority-fields'
import { SuggestionHint } from '@/components/learning-priority-suggestion'
import { Badge, BadgeDot } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { WordDialog } from '@/components/word-dialog'
import { WordPronunciationPlayer } from '@/components/word-pronunciation-player'
import { formatDateTime } from '@/lib/format'
import { learningPriorityLevelLabels } from '@/modules/content/learning-priority/domain'
import {
  differsFromSuggestion,
  type PriorityCellView,
  type PriorityScopeView,
} from '@/modules/content/learning-priority/view'
import type { ArchivedFilter, BaseWordListItem } from '@/modules/content/service'
import type { WordPronunciationAudio } from '@/modules/content/tts/contracts'

export type BaseWordPriorityColumn = {
  cells: Record<string, PriorityCellView>
  /** Set when 用途 and 主题 select one exact scope; enables editing in place and bulk setting. */
  scope: PriorityScopeView | null
  /** Opens the cross-scope Sheet for a Word. */
  sheetHrefs: Record<string, string>
}

function PriorityCell({
  word,
  column,
  canUpdate,
}: {
  word: BaseWordListItem
  column: BaseWordPriorityColumn
  canUpdate: boolean
}) {
  const cell = column.cells[word.id] ?? { kind: 'unassigned' }
  if (cell.kind === 'unassigned') return <span className="text-muted-foreground">未加入词本</span>
  if (cell.kind === 'single') {
    const differs = differsFromSuggestion(cell.level, cell.suggestion)
    const content = (
      <>
        <PriorityLevelText level={cell.level} />
        {!cell.level || differs ? (
          <SuggestionHint suggestion={cell.suggestion} differs={differs} />
        ) : cell.reasonZh ? (
          <span className="max-w-80 truncate text-sm text-muted-foreground">{cell.reasonZh}</span>
        ) : null}
      </>
    )
    if (!column.scope || !canUpdate || word.archivedAt) {
      return <div className="flex min-w-0 flex-col items-start gap-0.5">{content}</div>
    }
    return (
      <LearningPriorityDialog
        wordId={word.id}
        lemma={word.lemma}
        scope={column.scope}
        current={{ level: cell.level, reasonZh: cell.reasonZh }}
        suggestion={cell.suggestion}
      >
        {content}
      </LearningPriorityDialog>
    )
  }
  const levels = (['high', 'medium', 'low'] as const).filter((level) => cell.counts[level] > 0)
  const unset = cell.total - cell.set
  return (
    <Link
      href={column.sheetHrefs[word.id] ?? '#'}
      scroll={false}
      aria-label={`${word.lemma}：${cell.total} 个主题中已设置 ${cell.set} 个，查看全部`}
      className="group/priority -mx-2 -my-1 inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 outline-none hover:bg-accent-muted hover:text-accent-muted-foreground focus-visible:bg-accent-muted focus-visible:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="flex min-w-0 flex-col items-start gap-1">
        <span className="flex flex-wrap items-center gap-1.5">
          {cell.total === 1 && levels[0] ? (
            <PriorityLevelText level={levels[0]} />
          ) : (
            levels.map((level) => (
              <Badge
                key={level}
                variant="outline"
                className="h-auto gap-1.5 border-border bg-card py-0.5 text-foreground dark:border-border"
              >
                <PriorityLevelText level={level} className="gap-1.5" />
                <span className="text-muted-foreground tabular-nums">{cell.counts[level]}</span>
              </Badge>
            ))
          )}
          {unset > 0 ? (
            <Badge
              variant="outline"
              className="h-auto gap-1.5 border-dashed border-border bg-transparent py-0.5 font-normal text-muted-foreground group-focus-visible/priority:border-accent-muted-foreground group-focus-visible/priority:text-accent-muted-foreground dark:border-border"
            >
              未设置
              {cell.total > 1 ? <span className="tabular-nums">{unset}</span> : null}
            </Badge>
          ) : null}
        </span>
        {cell.differs > 0 ? (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground group-focus-visible/priority:text-accent-muted-foreground/80">
            <BadgeDot tone="warning" />
            {cell.total === 1 ? '与建议不同' : `${cell.differs} 处与建议不同`}
          </span>
        ) : null}
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground opacity-30 transition-[opacity,translate,color] duration-150 group-hover/priority:text-accent-muted-foreground group-hover/priority:opacity-100 group-focus-visible/priority:text-accent-muted-foreground group-focus-visible/priority:opacity-100 motion-safe:group-hover/priority:translate-x-0.5 motion-safe:group-focus-visible/priority:translate-x-0.5 motion-reduce:transition-none"
      />
    </Link>
  )
}

/** Selection is scoped to this page; the server keys this component by filters and row identities. */
export function BaseWordTable({
  items,
  pronunciationByWord,
  canUpdate,
  query,
  archived,
  page,
  emptyState,
  toolbar,
  toolbarActions,
  filterChips,
  priority,
}: {
  items: BaseWordListItem[]
  pronunciationByWord: Record<string, WordPronunciationAudio[]>
  canUpdate: boolean
  query: string
  archived: ArchivedFilter
  page: number
  emptyState: ReactNode
  toolbar?: ReactNode
  toolbarActions?: ReactNode
  filterChips?: ReactNode
  priority?: BaseWordPriorityColumn
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const selectableIds = items.filter((word) => !word.archivedAt).map((word) => word.id)
  const selected = selectedIds.filter((id) => selectableIds.includes(id))
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.includes(id))
  const selectedWords = items.filter((word) => selected.includes(word.id))
  // Rows a suggestion would change in the selected scope; the rest are listed as skipped.
  const adoptable = selectedWords.filter((word) => {
    const cell = priority?.cells[word.id]
    return cell?.kind === 'single' && cell.suggestion && cell.suggestion.level !== cell.level
  })
  const adoptSkipped = selectedWords.length - adoptable.length

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-8 gap-y-5">
        {toolbar}
        <ActionGroup
          className="ml-auto min-h-11 md:min-h-8 pointer-coarse:min-h-11"
          secondary={
            canUpdate ? (
              <BulkSelectionActions
                count={selected.length}
                unit="个词条"
                onClear={() => setSelectedIds([])}
              >
                {priority?.scope ? (
                  <BulkConfirmDialog
                    triggerLabel={`设置优先级（${selected.length}）`}
                    triggerIcon={<Pencil aria-hidden="true" data-icon="inline-start" />}
                    title={`设置所选 ${selected.length} 个词条的学习优先级`}
                    description={`${priority.scope.purposeName} · ${priority.scope.themeName}。所选词条使用同一等级和理由，下次发布对应词本后对学员可见。`}
                    itemsLabel="涉及词条"
                    items={selectedWords.map((word) => ({ id: word.id, label: word.lemma }))}
                    confirmLabel={`确认设置（${selected.length}）`}
                    confirmVariant="default"
                    loadingLabel="正在设置学习优先级…"
                    action={setWordsLearningPriorityAction}
                    onSuccess={() => setSelectedIds([])}
                  >
                    {selected.map((id) => (
                      <input key={id} type="hidden" name="wordIds" value={id} />
                    ))}
                    <input type="hidden" name="purposeId" value={priority.scope.purposeId} />
                    <input type="hidden" name="themeId" value={priority.scope.themeId} />
                    <PriorityFields defaultLevel={null} defaultReason="" allowUnset />
                  </BulkConfirmDialog>
                ) : null}
                {priority?.scope ? (
                  <BulkConfirmDialog
                    triggerLabel={`采用建议（${adoptable.length}）`}
                    triggerIcon={<Sparkles aria-hidden="true" data-icon="inline-start" />}
                    triggerDisabled={adoptable.length === 0}
                    title={`所选词条采用建议（${adoptable.length}）`}
                    description={`${priority.scope.purposeName} · ${priority.scope.themeName}。理由记为词表依据，下次发布对应词本后对学员可见。${
                      adoptSkipped
                        ? `跳过 ${adoptSkipped} 个：没有建议、已与建议一致或不在该主题的词本中。`
                        : ''
                    }`}
                    itemsLabel="涉及词条"
                    items={adoptable.map((word) => {
                      const cell = priority.cells[word.id]
                      const suggestion = cell?.kind === 'single' ? cell.suggestion : null
                      return {
                        id: word.id,
                        label: word.lemma,
                        detail: suggestion
                          ? `→ ${learningPriorityLevelLabels[suggestion.level]}`
                          : undefined,
                      }
                    })}
                    confirmLabel={`确认采用（${adoptable.length}）`}
                    confirmVariant="default"
                    loadingLabel="正在采用建议…"
                    action={adoptLearningPrioritySuggestionsAction}
                    onSuccess={() => setSelectedIds([])}
                  >
                    <input type="hidden" name="mode" value="scope-words" />
                    {adoptable.map((word) => (
                      <input key={word.id} type="hidden" name="wordIds" value={word.id} />
                    ))}
                    <input type="hidden" name="purposeId" value={priority.scope.purposeId} />
                    <input type="hidden" name="themeId" value={priority.scope.themeId} />
                  </BulkConfirmDialog>
                ) : null}
                <BulkConfirmDialog
                  triggerLabel={`归档所选词条（${selected.length}）`}
                  triggerIcon={<Archive aria-hidden="true" data-icon="inline-start" />}
                  triggerVariant="destructive"
                  title={`归档选中的 ${selected.length} 个词条？`}
                  description="归档后这些词条不再参与生成与审核，历史内容版本仍会保留；已发布内容不会下架。"
                  itemsLabel="涉及词条"
                  items={selectedWords.map((word) => ({ id: word.id, label: word.lemma }))}
                  confirmLabel="确认归档"
                  confirmVariant="destructive"
                  loadingLabel="正在归档词条…"
                  action={archiveWordsAction}
                  onSuccess={() => setSelectedIds([])}
                >
                  {selected.map((id) => (
                    <input key={id} type="hidden" name="wordIds" value={id} />
                  ))}
                </BulkConfirmDialog>
              </BulkSelectionActions>
            ) : null
          }
          primary={toolbarActions}
        />
      </div>
      {filterChips}
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableCaption className="sr-only">基础词条列表</TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {canUpdate ? (
                <TableHead className="w-10 px-3" aria-label="选择">
                  <Checkbox
                    aria-label="选择本页全部未归档词条"
                    checked={allSelected}
                    indeterminate={selected.length > 0 && !allSelected}
                    disabled={selectableIds.length === 0}
                    onCheckedChange={(checked) => setSelectedIds(checked ? selectableIds : [])}
                  />
                </TableHead>
              ) : null}
              <TableHead className={priority ? 'w-[18%]' : 'w-[30%]'}>单词</TableHead>
              <TableHead>发音</TableHead>
              {priority ? <TableHead className="w-[30%]">学习优先级</TableHead> : null}
              <TableHead>登记方式</TableHead>
              <TableHead className="hidden md:table-cell">登记人</TableHead>
              <TableHead className="hidden md:table-cell">登记时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={(canUpdate ? 7 : 6) + (priority ? 1 : 0)}
                  className="h-64 whitespace-normal"
                >
                  {emptyState}
                </TableCell>
              </TableRow>
            ) : null}
            {items.map((word) => (
              <TableRow
                key={word.id}
                data-state={selected.includes(word.id) ? 'selected' : undefined}
              >
                {canUpdate ? (
                  <TableCell className="px-3">
                    <Checkbox
                      aria-label={`选择 ${word.lemma}${word.archivedAt ? '（已归档）' : ''}`}
                      checked={selected.includes(word.id)}
                      disabled={Boolean(word.archivedAt)}
                      onCheckedChange={(checked) =>
                        setSelectedIds((current) =>
                          checked
                            ? [...new Set([...current, word.id])]
                            : current.filter((id) => id !== word.id),
                        )
                      }
                    />
                  </TableCell>
                ) : null}
                <TableCell className="max-w-80 whitespace-normal">
                  <span lang="en" className="ctxa-type-word font-medium wrap-anywhere">
                    {word.lemma}
                  </span>
                </TableCell>
                <TableCell>
                  <WordPronunciationPlayer
                    lemma={word.lemma}
                    audio={pronunciationByWord[word.id]}
                  />
                </TableCell>
                {priority ? (
                  <TableCell className="max-w-96 whitespace-normal">
                    <PriorityCell word={word} column={priority} canUpdate={canUpdate} />
                  </TableCell>
                ) : null}
                <TableCell className="text-muted-foreground">
                  {word.registrationMethod === 'agent' ? 'Agent 生成' : '手工录入'}
                </TableCell>
                <TableCell className="hidden max-w-60 whitespace-normal text-muted-foreground wrap-anywhere md:table-cell">
                  {word.createdByName}
                </TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell tabular-nums">
                  {formatDateTime(word.createdAt)}
                </TableCell>
                <TableCell className="text-right">
                  {canUpdate ? (
                    <div className="flex items-center justify-end gap-2">
                      {!word.archivedAt ? (
                        <WordDialog
                          word={{ id: word.id, lemma: word.lemma }}
                          query={query}
                          archived={archived}
                          page={page}
                          trigger={
                            <Button variant="outline" size="sm">
                              编辑
                            </Button>
                          }
                        />
                      ) : null}
                      <AlertConfirmButton
                        action={setWordArchivedAction.bind(null, word.id, !word.archivedAt)}
                        triggerLabel={word.archivedAt ? '恢复' : '归档'}
                        title={word.archivedAt ? '恢复词条？' : '归档词条？'}
                        description={
                          word.archivedAt
                            ? '恢复后词条重新参与内容工作流。'
                            : '归档后词条不再参与生成与审核，历史内容版本仍会保留；已发布内容不会下架。'
                        }
                        confirmLabel={word.archivedAt ? '确认恢复' : '确认归档'}
                        triggerVariant={word.archivedAt ? 'outline' : 'destructive'}
                        confirmVariant={word.archivedAt ? 'default' : 'destructive'}
                      />
                    </div>
                  ) : (
                    <span className="text-muted-foreground">只读</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
