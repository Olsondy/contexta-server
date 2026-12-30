'use client'

import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  Download,
  ListChecks,
  LockKeyhole,
  LockKeyholeOpen,
  Upload,
} from 'lucide-react'
import Link from 'next/link'
import { type ReactNode, useState } from 'react'
import { setWordbooksArchivedAction } from '@/app/dashboard/actions/content'
import { setWordbooksAccessTierAction } from '@/app/dashboard/actions/entitlements'
import { BulkConfirmDialog, BulkSelectionActions } from '@/components/bulk-selection'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { WordbookCoverCard } from '@/components/wordbook-cover-card'
import type { WordbookPricingCatalog } from '@/components/wordbook-form'
import {
  archiveBlockLabels,
  planWordbookBulkActions,
  type SelectableWordbook,
} from '@/components/wordbook-list-selection'
import { WordbookMoreActions } from '@/components/wordbook-more-actions'
import type { WordbookCardDto } from '@/modules/content/generation/wordbook-service'
import type { WordbookPublishSummary } from '@/modules/content/release/wordbook-publishing'
import { exportHistoryPath, newExportHref } from '@/modules/content-transfer/contracts'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'

type WordbookGroup = { purposeCode: string; purposeName: string; items: WordbookCardDto[] }

/** The service orders by purpose, so each purpose is one consecutive run. */
function groupByPurpose(items: WordbookCardDto[]): WordbookGroup[] {
  const groups: WordbookGroup[] = []
  for (const item of items) {
    const last = groups.at(-1)
    if (last?.purposeCode === item.purposeCode) last.items.push(item)
    else
      groups.push({ purposeCode: item.purposeCode, purposeName: item.purposeName, items: [item] })
  }
  return groups
}

const gridClassName =
  'grid grid-cols-[repeat(auto-fill,minmax(min(100%,27.5rem),1fr))] gap-x-6 gap-y-5'

const emptySummary: WordbookPublishSummary = { publishedMembers: 0, pending: 0 }

type Permissions = {
  canEdit: boolean
  canManageAccess: boolean
  canReadAudit: boolean
  canExport?: boolean
  pendingImports?: number
  /** Present only for actors who can change store pricing. */
  pricing?: WordbookPricingCatalog
}

/**
 * The wordbook toolbar and cards. 选择 switches the cards into selection mode for bulk free /
 * paid and archive / restore; a new filter (`filterKey`) starts an empty selection.
 */
export function WordbookList({
  items,
  publishSummaries,
  grouped,
  filterKey,
  filters,
  createAction,
  chips,
  empty,
  ...permissions
}: {
  items: WordbookCardDto[]
  publishSummaries: Record<string, WordbookPublishSummary>
  /** One group per learning purpose; off when a single purpose is filtered. */
  grouped: boolean
  filterKey: string
  filters: ReactNode
  createAction: ReactNode
  chips: ReactNode
  empty: ReactNode
} & Permissions) {
  const canSelect =
    permissions.canEdit || permissions.canManageAccess || permissions.canExport === true
  const [selecting, setSelecting] = useState(false)
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({
    key: filterKey,
    ids: [],
  })
  // Selected books that left the list (e.g. archived under 未归档) drop out of the selection.
  const selected =
    selection.key === filterKey ? items.filter((item) => selection.ids.includes(item.id)) : []
  const selectedIds = new Set(selected.map((item) => item.id))
  const clearSelection = () => setSelection({ key: filterKey, ids: [] })

  function setSelected(ids: string[], checked: boolean) {
    setSelection((previous) => {
      const current = previous.key === filterKey ? previous.ids : []
      return {
        key: filterKey,
        ids: checked
          ? [...new Set([...current, ...ids])]
          : current.filter((id) => !ids.includes(id)),
      }
    })
  }

  const cardProps = {
    ...permissions,
    selecting: canSelect && selecting,
    selectedIds,
    onSelectedChange: setSelected,
    summaryOf: (id: string) => publishSummaries[id] ?? emptySummary,
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        {filters}
        <div className="ml-auto flex min-h-11 flex-wrap items-center justify-end gap-4 md:min-h-8 md:gap-2 pointer-coarse:min-h-11 pointer-coarse:gap-4">
          {canSelect && selecting ? (
            <WordbookBulkActions selected={selected} onClear={clearSelection} {...permissions} />
          ) : null}
          {canSelect && (selecting || items.length > 0) ? (
            <Button
              variant="outline"
              onClick={() => {
                setSelecting(!selecting)
                clearSelection()
              }}
            >
              {selecting ? (
                <Check aria-hidden="true" data-icon="inline-start" />
              ) : (
                <ListChecks aria-hidden="true" data-icon="inline-start" />
              )}
              {selecting ? '完成' : '选择'}
            </Button>
          ) : null}
          {permissions.canExport && !selecting && (
            <Button variant="outline" render={<Link href={exportHistoryPath} />}>
              <Download aria-hidden="true" data-icon="inline-start" />
              导出
            </Button>
          )}
          {permissions.pendingImports !== undefined && (
            <Button
              variant="outline"
              render={<Link href={importHistoryPath} />}
              aria-label={
                permissions.pendingImports > 0
                  ? `导入，${permissions.pendingImports} 个待处理`
                  : '导入'
              }
            >
              <Upload aria-hidden="true" data-icon="inline-start" />
              导入
              {permissions.pendingImports > 0 && (
                <span className="rounded-full bg-muted px-2 tabular-nums" aria-hidden="true">
                  {permissions.pendingImports}
                </span>
              )}
            </Button>
          )}
          {createAction}
        </div>
      </div>
      {chips}

      {items.length === 0 ? (
        empty
      ) : grouped ? (
        <div className="flex flex-col gap-7">
          {groupByPurpose(items).map((group) => (
            <WordbookPurposeGroup key={group.purposeCode} group={group} {...cardProps} />
          ))}
        </div>
      ) : (
        <WordbookGrid items={items} {...cardProps} />
      )}
    </>
  )
}

type CardProps = Permissions & {
  selecting: boolean
  selectedIds: ReadonlySet<string>
  onSelectedChange: (ids: string[], checked: boolean) => void
  summaryOf: (id: string) => WordbookPublishSummary
}

function WordbookGrid({
  items,
  canEdit,
  canManageAccess,
  canReadAudit,
  canExport,
  pricing,
  selecting,
  selectedIds,
  onSelectedChange,
  summaryOf,
}: { items: WordbookCardDto[] } & CardProps) {
  return (
    <div data-stagger="" className={gridClassName}>
      {items.map((wordbook) => (
        <WordbookCoverCard
          key={wordbook.id}
          wordbook={wordbook}
          publishSummary={summaryOf(wordbook.id)}
          canEdit={canEdit}
          canManageAccess={canManageAccess}
          pricing={
            pricing && !wordbook.archivedAt
              ? {
                  tierId: pricing.wordbookTiers[wordbook.id] ?? null,
                  revision: pricing.revision,
                  tiers: pricing.tiers,
                }
              : undefined
          }
          moreActions={
            canEdit || canManageAccess || canReadAudit || canExport ? (
              <WordbookMoreActions
                wordbookId={wordbook.id}
                archived={Boolean(wordbook.archivedAt)}
                archiveBlock={wordbook.archiveBlock}
                canArchive={canEdit}
                canExport={canExport}
                canReadAudit={canReadAudit}
                accessTier={wordbook.accessTier}
                canManageAccess={canManageAccess}
                triggerLabel={`${wordbook.name}更多操作`}
              />
            ) : undefined
          }
          selection={
            selecting
              ? {
                  selected: selectedIds.has(wordbook.id),
                  onSelectedChange: (checked) => onSelectedChange([wordbook.id], checked),
                }
              : undefined
          }
        />
      ))}
    </div>
  )
}

function WordbookPurposeGroup({ group, ...cardProps }: { group: WordbookGroup } & CardProps) {
  const published = group.items.filter((wordbook) => wordbook.publishedVersion !== null).length
  const failed = group.items.filter((wordbook) => wordbook.statusCounts.failed > 0).length
  const selectedCount = group.items.filter((wordbook) =>
    cardProps.selectedIds.has(wordbook.id),
  ).length
  return (
    <Collapsible
      defaultOpen
      render={<section aria-label={group.purposeName} data-wordbook-group={group.purposeCode} />}
      className="flex min-w-0 flex-col"
    >
      <div className="flex min-w-0 items-center gap-3">
        {cardProps.selecting ? (
          <Checkbox
            checked={selectedCount === group.items.length}
            indeterminate={selectedCount > 0 && selectedCount < group.items.length}
            onCheckedChange={(checked) =>
              cardProps.onSelectedChange(
                group.items.map((wordbook) => wordbook.id),
                checked,
              )
            }
            aria-label={`全选${group.purposeName}`}
          />
        ) : null}
        <h2>
          <CollapsibleTrigger className="flex min-h-8 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <ChevronRight
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-(--ease-out) in-aria-expanded:rotate-90 motion-reduce:transition-none"
            />
            <span className="font-medium">{group.purposeName}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {group.items.length} 本 · 已发布 {published}
            </span>
            {failed > 0 ? (
              <span className="text-xs text-destructive tabular-nums">· {failed} 本生成失败</span>
            ) : null}
          </CollapsibleTrigger>
        </h2>
      </div>
      <CollapsibleContent className="pt-1">
        <WordbookGrid items={group.items} {...cardProps} />
      </CollapsibleContent>
    </Collapsible>
  )
}

const asConfirmItems = (items: readonly SelectableWordbook[]) =>
  items.map((item) => ({ id: item.id, label: item.name }))

function WordbookIdInputs({ items }: { items: readonly SelectableWordbook[] }) {
  return items.map((item) => (
    <input key={item.id} type="hidden" name="wordbookIds" value={item.id} />
  ))
}

function WordbookBulkActions({
  selected,
  onClear,
  canEdit,
  canManageAccess,
  canExport,
}: { selected: WordbookCardDto[]; onClear: () => void } & Permissions) {
  const plan = planWordbookBulkActions(selected)
  const exportable = selected.filter((book) => !book.archivedAt)
  const blockedNote = Object.entries(archiveBlockLabels)
    .map(([block, label]) => {
      const count = plan.archiveBlocked.filter((item) => item.archiveBlock === block).length
      return count > 0 ? `${count} 本${label}` : null
    })
    .filter(Boolean)
    .join('、')
  return (
    <BulkSelectionActions count={selected.length} unit="本词本" onClear={onClear}>
      {canExport && exportable.length > 0 && (
        <Button
          variant="outline"
          render={<Link href={newExportHref(exportable.map((book) => book.id))} />}
        >
          <Download aria-hidden="true" data-icon="inline-start" />
          导出（{exportable.length}）
        </Button>
      )}
      {canManageAccess ? (
        <>
          <BulkConfirmDialog
            triggerLabel={`设为付费（${plan.paid.length}）`}
            triggerIcon={<LockKeyhole aria-hidden="true" data-icon="inline-start" />}
            triggerDisabled={plan.paid.length === 0}
            title={`将 ${plan.paid.length} 本词本设为付费？`}
            description="没有词本权益的学员只能学习前面的试学词，其余词需要权益才能练习。正在进行的练习可以完成。"
            itemsLabel="涉及词本"
            items={asConfirmItems(plan.paid)}
            itemKind="name"
            confirmLabel="确认设为付费"
            confirmVariant="default"
            loadingLabel="正在保存…"
            action={setWordbooksAccessTierAction.bind(null, 'paid')}
            onSuccess={onClear}
          >
            <WordbookIdInputs items={plan.paid} />
          </BulkConfirmDialog>
          <BulkConfirmDialog
            triggerLabel={`设为免费（${plan.free.length}）`}
            triggerIcon={<LockKeyholeOpen aria-hidden="true" data-icon="inline-start" />}
            triggerDisabled={plan.free.length === 0}
            title={`将 ${plan.free.length} 本词本设为免费？`}
            description="所有学员都可以学习这些词本的全部词，已有权益记录保留。"
            itemsLabel="涉及词本"
            items={asConfirmItems(plan.free)}
            itemKind="name"
            confirmLabel="确认设为免费"
            confirmVariant="default"
            loadingLabel="正在保存…"
            action={setWordbooksAccessTierAction.bind(null, 'free')}
            onSuccess={onClear}
          >
            <WordbookIdInputs items={plan.free} />
          </BulkConfirmDialog>
        </>
      ) : null}
      {canEdit && plan.restore.length > 0 ? (
        <BulkConfirmDialog
          triggerLabel={`恢复（${plan.restore.length}）`}
          triggerIcon={<ArchiveRestore aria-hidden="true" data-icon="inline-start" />}
          title={`恢复 ${plan.restore.length} 本词本？`}
          description="恢复后可以继续添加词条、提交审核和发布。"
          itemsLabel="涉及词本"
          items={asConfirmItems(plan.restore)}
          itemKind="name"
          confirmLabel="确认恢复"
          confirmVariant="default"
          loadingLabel="正在恢复…"
          action={setWordbooksArchivedAction.bind(null, false)}
          onSuccess={onClear}
        >
          <WordbookIdInputs items={plan.restore} />
        </BulkConfirmDialog>
      ) : null}
      {canEdit && plan.archive.length + plan.archiveBlocked.length > 0 ? (
        <BulkConfirmDialog
          triggerLabel={`归档（${plan.archive.length}）`}
          triggerIcon={<Archive aria-hidden="true" data-icon="inline-start" />}
          triggerVariant="destructive"
          triggerDisabled={plan.archive.length === 0}
          title={`归档 ${plan.archive.length} 本词本？`}
          description="归档后不能添加词条、提交审核或发布，现有成员和历史记录仍会保留。"
          itemsLabel="涉及词本"
          items={asConfirmItems(plan.archive)}
          itemKind="name"
          confirmLabel="确认归档"
          confirmVariant="destructive"
          loadingLabel="正在归档…"
          action={setWordbooksArchivedAction.bind(null, true)}
          onSuccess={onClear}
        >
          <WordbookIdInputs items={plan.archive} />
          {blockedNote ? (
            <p className="text-sm text-muted-foreground">另有 {blockedNote}，不会归档。</p>
          ) : null}
        </BulkConfirmDialog>
      ) : null}
    </BulkSelectionActions>
  )
}
