'use client'

import { History, TriangleAlert, Upload } from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { type ReactNode, useActionState, useEffect, useId, useOptimistic, useState } from 'react'
import { toast } from 'sonner'
import { publishWordbookAction, type ReleaseActionState } from '@/app/dashboard/actions/release'
import { PendingPanelSkeleton, usePendingNavigation } from '@/components/pending-navigation'
import { ReleaseResult } from '@/components/release-presentation'
import { SheetActions, SheetBody } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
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
import { Textarea } from '@/components/ui/textarea'
import { randomUuid } from '@/lib/client-uuid'
import type { PublishBlocker, PublishPlanEntry } from '@/modules/content/release/publish-plan'
import type { WordbookPublishBlocker } from '@/modules/content/release/wordbook-publishing'

const RELEASE_ITEM_LIMIT = 500

export type WordbookPublishingPlan = {
  activeRelease: {
    id: string
    version: number
    activatedAt: string | null
    itemCount: number
  } | null
  publishedReleaseCount: number
  wordbookBlockers: WordbookPublishBlocker[]
  entries: PublishPlanEntry[]
  publishWordIds: string[]
  counts: {
    members: number
    add: number
    update: number
    keep: number
    remove: number
    inReview: number
    audioBlocked: number
    priorityChanged: number
    keptPublished: number
  }
  hasChanges: boolean
}

/** What the release band needs; member details travel only with the open publish sheet. */
export type WordbookPublishingSummary = Omit<
  WordbookPublishingPlan,
  'entries' | 'publishWordIds'
> & {
  publishCount: number
}

const wordbookBlockerLabels: Record<WordbookPublishBlocker, string> = {
  wordbook_archived: '词本已归档',
  wordbook_title_en_missing: '词本缺少英文标题',
  wordbook_cover_missing: '词本缺少封面',
  wordbook_cover_invalid: '词本封面无效',
}

function blockerLabel(entry: PublishPlanEntry): string {
  const labels: Record<PublishBlocker, string> = {
    no_revision: '未生成内容',
    word_archived: '词条已归档',
    not_approved: entry.revisionStatus === 'in_review' ? '审核中' : '草稿',
    review_not_ready: '内容检查未通过',
    audio_invalid: '音频文件异常',
    mock_content: '模拟内容不能正式发布',
  }
  return entry.blockers.map((blocker) => labels[blocker]).join('、')
}

function updateLabel(entry: PublishPlanEntry): string {
  if (entry.latestRevisionNumber !== entry.publishedRevisionNumber) return '内容更新'
  if (entry.audioChanged && entry.priorityChanged) return '音频与学习优先级更新'
  if (entry.audioChanged) return '音频更新'
  if (entry.priorityChanged) return '学习优先级更新'
  return '内容更新'
}

type ChangeFilter = 'all' | 'add' | 'update'

function PublishSheet({
  wordbookId,
  plan,
  onClose,
}: {
  wordbookId: string
  plan: WordbookPublishingPlan
  onClose: () => void
}) {
  const prefix = useId()
  const [idempotencyKey] = useState(() => randomUuid())
  const [removalConfirmed, setRemovalConfirmed] = useState(false)
  const [filter, setFilter] = useState<ChangeFilter>('all')
  const [state, action, pending] = useActionState(
    async (_state: ReleaseActionState, data: FormData) => {
      try {
        return await publishWordbookAction({}, data)
      } catch {
        return { error: '未能确认发布结果，请刷新检查后再试。' }
      }
    },
    {},
  )
  useEffect(() => {
    if (!state.success) return
    toast.success(state.success)
    // Closing navigates back to the wordbook, which renders the new release.
    onClose()
  }, [state, onClose])

  const { counts, entries } = plan
  const changed = entries.filter((entry) => entry.change === 'add' || entry.change === 'update')
  const shown = changed.filter((entry) => filter === 'all' || entry.change === filter)
  const removed = entries.filter((entry) => entry.change === 'remove')
  const held = entries.filter((entry) => entry.change === 'none' || entry.keepsPublished)
  const total = plan.publishWordIds.length
  const overLimit = total > RELEASE_ITEM_LIMIT
  const filters: Array<{ value: ChangeFilter; label: string; count: number }> = [
    { value: 'all', label: '全部变更', count: changed.length },
    { value: 'add', label: '新增', count: counts.add },
    { value: 'update', label: '更新', count: counts.update },
  ]
  return (
    <form action={action} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <input type="hidden" name="wordbookId" value={wordbookId} />
      <input type="hidden" name="expectedActiveReleaseId" value={plan.activeRelease?.id ?? ''} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {plan.publishWordIds.map((wordId) => (
        <input key={wordId} type="hidden" name="expectedWordIds" value={wordId} />
      ))}
      {removalConfirmed &&
        removed.map((entry) => (
          <input
            key={entry.wordId}
            type="hidden"
            name="confirmedRemovedWordIds"
            value={entry.wordId}
          />
        ))}
      <SheetBody className="space-y-6">
        <p className="text-base" role="status">
          发布后学习端提供 <strong className="font-semibold tabular-nums">{total}</strong>{' '}
          个词条：新增 {counts.add}
          ，更新 {counts.update}
          {counts.priorityChanged > 0 ? `（其中学习优先级变化 ${counts.priorityChanged}）` : ''}
          ，保留 {counts.keep}
          {removed.length > 0 ? `，移除 ${removed.length}` : ''}。
        </p>
        {overLimit ? (
          <Alert variant="destructive">
            <AlertDescription>
              一个发布版本最多包含 {RELEASE_ITEM_LIMIT} 个词条，请先从词本移除一部分词条。
            </AlertDescription>
          </Alert>
        ) : null}
        {removed.length > 0 ? (
          <Alert variant="destructive">
            <AlertDescription className="space-y-3">
              <p>发布后，以下 {removed.length} 个词条不再提供给学习端：</p>
              <ul className="space-y-1">
                {removed.map((entry) => (
                  <li key={entry.wordId} className="flex flex-wrap items-baseline gap-x-2">
                    <span lang="en" className="ctxa-type-word font-medium wrap-anywhere">
                      {entry.lemma}
                    </span>
                    <span>
                      {entry.inWordbook
                        ? `最新内容不能发布（${blockerLabel(entry)}）`
                        : '已从词本移除'}
                    </span>
                  </li>
                ))}
              </ul>
              <Field orientation="horizontal">
                <Checkbox
                  id={`${prefix}-confirm-removal`}
                  checked={removalConfirmed}
                  onCheckedChange={(checked) => setRemovalConfirmed(checked === true)}
                  disabled={pending}
                />
                <FieldLabel htmlFor={`${prefix}-confirm-removal`} className="font-normal">
                  确认移除这 {removed.length} 个词条
                </FieldLabel>
              </Field>
            </AlertDescription>
          </Alert>
        ) : null}
        {changed.length > 0 ? (
          <Tabs
            value={filter}
            onValueChange={setFilter}
            render={<section aria-label="本次变更" />}
            className="min-w-0 gap-3"
          >
            {counts.add > 0 && counts.update > 0 ? (
              <div className="min-w-0 overflow-x-auto overscroll-x-contain scrollbar-none [&::-webkit-scrollbar]:hidden">
                <TabsList
                  variant="line"
                  motion="slide"
                  aria-label="发布变更分类"
                  className="gap-4 px-0"
                >
                  {filters.map((item) => (
                    <TabsTrigger key={item.value} value={item.value} className="tabular-nums">
                      {item.label} {item.count}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
            ) : null}
            <TabsContent
              value={filter}
              motion="slide"
              aria-label="发布变更词条"
              className="min-w-0 rounded-lg border bg-card"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>单词</TableHead>
                    <TableHead>本次变更</TableHead>
                    <TableHead>内容版本</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((entry) => (
                    <TableRow key={entry.wordId}>
                      <TableCell lang="en" className="ctxa-type-word font-medium">
                        {entry.lemma}
                      </TableCell>
                      <TableCell>
                        <Badge variant="status">
                          <BadgeDot tone={entry.change === 'add' ? 'neutral' : 'warning'} />
                          <BadgeLabel>
                            {entry.change === 'add' ? '新增' : updateLabel(entry)}
                          </BadgeLabel>
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground tabular-nums">
                        {entry.change === 'update' &&
                        entry.publishedRevisionNumber !== entry.latestRevisionNumber
                          ? `第 ${entry.publishedRevisionNumber} 版 → 第 ${entry.latestRevisionNumber} 版`
                          : `第 ${entry.latestRevisionNumber} 版`}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TabsContent>
          </Tabs>
        ) : null}
        {held.length > 0 ? (
          <details className="border-t pt-4 text-sm" open={counts.audioBlocked > 0}>
            <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
              暂不能发布 · {held.length}
            </summary>
            <ul className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {held.map((entry) => (
                <li key={entry.wordId} className="flex items-baseline justify-between gap-3">
                  <span lang="en" className="ctxa-type-word font-medium wrap-anywhere">
                    {entry.lemma}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {entry.keepsPublished
                      ? `${blockerLabel(entry)}，保留线上 v${entry.publishedRevisionNumber}`
                      : blockerLabel(entry)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <Field>
          <FieldLabel htmlFor={`${prefix}-notes`}>发布说明（选填）</FieldLabel>
          <Textarea id={`${prefix}-notes`} name="releaseNotes" maxLength={500} disabled={pending} />
        </Field>
        <ReleaseResult state={state} />
      </SheetBody>
      <SheetActions>
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <LoadingButton
          type="submit"
          loading={pending}
          loadingLabel="正在发布…"
          disabled={overLimit || (removed.length > 0 && !removalConfirmed)}
        >
          <Upload aria-hidden="true" data-icon="inline-start" />
          发布 {total} 个词条
        </LoadingButton>
      </SheetActions>
    </form>
  )
}

/**
 * A status phrase that narrows the member table to the words it counts. The whole phrase is the
 * link, so the target is not a lone underlined digit.
 */
function CountLink({
  href,
  count,
  label,
  children,
}: {
  href: string
  count: number
  label: string
  /** The phrase after the number, e.g. “个新词条待发布”. */
  children: ReactNode
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={`查看 ${count} 个${label}`}
      className="rounded-sm underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-current focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="font-medium text-foreground">{count}</span> {children}
    </Link>
  )
}

/** The release band of a wordbook: what learners read now, what publishing would change, and the publish action. */
export function WordbookPublishing({
  wordbookId,
  wordbookName,
  plan,
  publishPlan,
  publishHref,
  closeHref,
  canPublish,
  historyHref,
  inReviewHref,
  pendingHref,
  audioHref,
  unreadyHref,
  unreadyCount = 0,
  title,
  titleBadges,
  details,
  editAction,
  moreActions,
}: {
  wordbookId: string
  wordbookName: string
  /** Cheap overview for the page; it may count members the full checks later hold back. */
  plan: WordbookPublishingSummary
  /** Full publish checks, loaded only while the publish sheet is open (`publish=1`). */
  publishPlan: WordbookPublishingPlan | null
  publishHref: string
  closeHref: string
  canPublish: boolean
  historyHref: string
  inReviewHref: string
  pendingHref: string
  audioHref: string
  unreadyHref?: string
  unreadyCount?: number
  /** The wordbook name heading; the release badge follows it on the same line. */
  title: ReactNode
  /** Extra state after the release badge, such as 已归档. */
  titleBadges?: ReactNode
  /** Purpose, theme, source, access and scenes. */
  details: ReactNode
  editAction: ReactNode
  moreActions: ReactNode
}) {
  const searchParams = useSearchParams()
  const { navigate } = usePendingNavigation()
  // The sheet lives in the URL so the full checks load on demand; it opens and closes at once.
  const [open, setOpen] = useOptimistic(canPublish && searchParams.get('publish') === '1')
  const openSheet = () => navigate(publishHref, { onStart: () => setOpen(true) })
  const closeSheet = () => navigate(closeHref, { replace: true, onStart: () => setOpen(false) })
  const { counts, activeRelease } = plan
  const total = plan.publishCount
  const publishable =
    plan.hasChanges && total > 0 && plan.wordbookBlockers.length === 0 && counts.audioBlocked === 0
  const releaseFacts = activeRelease ? (
    <span className="tabular-nums">
      线上 {activeRelease.itemCount} 个词条
      {activeRelease.activatedAt ? ` · 发布于 ${activeRelease.activatedAt}` : ''}
    </span>
  ) : null
  const todos = [
    unreadyCount > 0 && unreadyHref ? (
      <CountLink key="unready" href={unreadyHref} count={unreadyCount} label="未生成词条">
        个词条未生成
      </CountLink>
    ) : null,
    // New words and changes to published ones read differently: only the first is new to learners.
    counts.add > 0 ? (
      <CountLink key="add" href={pendingHref} count={counts.add} label="新词条待发布">
        个新词条待发布
      </CountLink>
    ) : null,
    counts.update > 0 ? (
      <CountLink key="update" href={pendingHref} count={counts.update} label="已发布词条有更新">
        个已发布词条有更新
      </CountLink>
    ) : null,
    counts.keptPublished > 0 ? (
      <span key="kept">{counts.keptPublished} 个已发布词条的新版本未批准，线上保留原版本</span>
    ) : null,
    counts.remove > 0 ? (
      <span key="remove" className="text-destructive">
        {counts.remove} 个词条将从学习端移除
      </span>
    ) : null,
    counts.audioBlocked > 0 ? (
      <span key="audio">
        <CountLink href={audioHref} count={counts.audioBlocked} label="音频异常的词条">
          个词条的音频文件异常
        </CountLink>
        ，修复后再发布
      </span>
    ) : null,
    counts.inReview > 0 ? (
      <CountLink key="review" href={inReviewHref} count={counts.inReview} label="待审核词条">
        个待审核
      </CountLink>
    ) : null,
    plan.wordbookBlockers.length > 0 ? (
      <span key="blockers" className="inline-flex items-center gap-1.5 text-warning">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
        {plan.wordbookBlockers.map((blocker) => wordbookBlockerLabels[blocker]).join('、')}
        ，处理后才能发布
      </span>
    ) : null,
  ].filter(Boolean)
  // Unready words already say what is missing; the fallback only speaks when nothing else does.
  const idle =
    todos.length === 0 ? (
      <span>
        {activeRelease
          ? '没有待发布的变更'
          : counts.members > 0
            ? '词条通过审核后可以发布'
            : '添加词条并通过审核后可以发布'}
      </span>
    ) : null
  return (
    <section aria-label="词本概况与发布" className="flex min-w-0 flex-col border-b pb-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          {/* The release state sits beside the name, the way the wordbook card reads. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {title}
            <Badge variant="status">
              <BadgeDot tone={activeRelease ? 'success' : 'neutral'} />
              <BadgeLabel>
                {activeRelease ? `已发布 v${activeRelease.version}` : '未发布'}
              </BadgeLabel>
            </Badge>
            {titleBadges}
          </div>
          {details}
          {/* What is live, then what the next release would change: one line under the details. */}
          <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {releaseFacts}
            {plan.publishedReleaseCount > 0 ? (
              <Button variant="link" size="sm" render={<Link href={historyHref} scroll={false} />}>
                <History aria-hidden="true" data-icon="inline-start" />
                版本记录
              </Button>
            ) : null}
            {(releaseFacts || plan.publishedReleaseCount > 0) && (todos.length > 0 || idle) ? (
              <span aria-hidden="true" className="h-3.5 w-px bg-border" />
            ) : null}
            {todos}
            {idle}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-4 md:gap-2 pointer-coarse:gap-4">
          {editAction}
          {canPublish ? (
            <Button disabled={!publishable} onClick={openSheet}>
              <Upload aria-hidden="true" data-icon="inline-start" />
              发布新版本
            </Button>
          ) : null}
          {moreActions}
        </div>
      </header>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) closeSheet()
        }}
      >
        <SheetContent
          side="right"
          className="min-h-0 overflow-hidden data-[side=right]:w-full sm:max-w-2xl"
        >
          <SheetHeader>
            <SheetTitle>发布 {wordbookName}</SheetTitle>
            <SheetDescription>
              {activeRelease
                ? `当前发布 v${activeRelease.version} · ${activeRelease.itemCount} 个词条`
                : '首次发布，发布后学习端可以看到这本词本'}
            </SheetDescription>
          </SheetHeader>
          {open && publishPlan ? (
            <PublishSheet wordbookId={wordbookId} plan={publishPlan} onClose={closeSheet} />
          ) : open ? (
            <SheetBody>
              <PendingPanelSkeleton rows={8} />
            </SheetBody>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  )
}
