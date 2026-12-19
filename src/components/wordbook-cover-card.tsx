import { ArrowRight, LockKeyhole, Pencil } from 'lucide-react'
import Link from 'next/link'
import type { CSSProperties, ReactNode } from 'react'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardTitle, interactiveCardClassName } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Progress } from '@/components/ui/progress'
import { WordbookCoverImage } from '@/components/wordbook-cover-image'
import type { WordbookPricingOptions } from '@/components/wordbook-form'
import { WordbookSheet } from '@/components/wordbook-sheet'
import { formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { WordbookCardDto } from '@/modules/content/generation/wordbook-service'
import type { WordbookPublishSummary } from '@/modules/content/release/wordbook-publishing'

const countFormatter = new Intl.NumberFormat('zh-CN')

type ReadinessItem = {
  key: string
  count: number
  label: string
}

/**
 * Only what needs someone's action (ADR 0106). What is left to prepare is the gap in the
 * published bar, so it is not listed again.
 */
function getReadinessItems(
  wordbook: WordbookCardDto,
  publishSummary: WordbookPublishSummary,
): ReadinessItem[] {
  const { statusCounts } = wordbook
  return [
    { key: 'pending', count: publishSummary.pending, label: '待发布' },
    { key: 'in-review', count: statusCounts.inReview, label: '待审核' },
    { key: 'running', count: statusCounts.running, label: '生成中' },
    { key: 'failed', count: statusCounts.failed, label: '生成失败' },
  ].filter((item) => item.count > 0)
}

/** Page-block thickness in px; grows on a log scale so large wordbooks stay book-shaped. */
export function getWordbookBookThickness(memberCount: number): number {
  if (memberCount <= 0) return 1
  return Math.min(9, Math.max(3, Math.round(2 + Math.log2(memberCount / 10))))
}

const liftClassName =
  'transition-transform duration-200 ease-(--ease-out) group-hover/card-link:-translate-y-0.5 group-focus-visible/card-link:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover/card-link:translate-y-0 motion-reduce:group-focus-visible/card-link:translate-y-0'

export type WordbookCardSelection = {
  selected: boolean
  onSelectedChange: (selected: boolean) => void
}

/** A wordbook as a book standing in front of its info card (UI-011). */
export function WordbookCoverCard({
  wordbook,
  publishSummary,
  canEdit = false,
  canManageAccess = false,
  pricing,
  moreActions,
  selection,
}: {
  wordbook: WordbookCardDto
  publishSummary: WordbookPublishSummary
  canEdit?: boolean
  /** Shows the free / paid choice in the edit sheet (ADR 0104). */
  canManageAccess?: boolean
  /** Tier choice in the edit sheet for store writers; omitted for archived books. */
  pricing?: WordbookPricingOptions
  /** The 更多 menu beside 编辑 under the cover. */
  moreActions?: ReactNode
  /** Selection mode: the whole card toggles selection and no longer opens the wordbook. */
  selection?: WordbookCardSelection
}) {
  const publishedCount = Math.min(publishSummary.publishedMembers, wordbook.memberCount)
  const readinessItems = getReadinessItems(wordbook, publishSummary)
  const bookStyle = {
    '--wordbook-book-thickness': `${getWordbookBookThickness(wordbook.memberCount)}px`,
  } as CSSProperties
  const hasCoverActions = canEdit || Boolean(moreActions)
  const linkClassName = 'group/card-link relative block h-full min-w-0 pt-8 outline-none'

  const content = (
    <>
      <Card
        data-wordbook-cover="true"
        className={cn(
          interactiveCardClassName,
          'min-h-40 gap-0 py-0 pt-5 pr-5 pl-44 group-focus-visible/card-link:ring-3 group-focus-visible/card-link:ring-ring/50 max-sm:min-h-34 max-sm:pt-4 max-sm:pr-4 max-sm:pl-34',
          hasCoverActions && 'min-h-52 max-sm:min-h-44',
          selection?.selected && 'ring-2 ring-accent',
        )}
      >
        <div className="flex flex-col pb-4">
          <div className="flex items-start gap-3">
            <CardTitle
              className="line-clamp-2 min-w-0 flex-1 text-lg leading-6.5 font-semibold wrap-anywhere max-sm:text-base max-sm:leading-6"
              title={wordbook.name}
            >
              {wordbook.name}
            </CardTitle>
            {selection ? (
              <Checkbox
                checked={selection.selected}
                onCheckedChange={(checked) => selection.onSelectedChange(checked)}
                onClick={(event) => event.stopPropagation()}
                aria-label={`选择${wordbook.name}`}
                className="mt-1"
              />
            ) : (
              <ArrowRight
                className="mt-1 size-4 shrink-0 text-muted-foreground transition-[color,transform] duration-150 ease-(--ease-out) group-hover/card-link:translate-x-0.5 group-hover/card-link:text-accent group-focus-visible/card-link:translate-x-0.5 group-focus-visible/card-link:text-accent motion-reduce:transition-none motion-reduce:group-hover/card-link:translate-x-0 motion-reduce:group-focus-visible/card-link:translate-x-0"
                aria-hidden="true"
              />
            )}
          </div>
          {wordbook.titleEn ? (
            <p
              lang="en"
              className="mt-0.5 truncate pr-7 text-sm leading-5 text-muted-foreground"
              title={wordbook.titleEn}
            >
              {wordbook.titleEn}
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            <span>
              {wordbook.purposeName} · {wordbook.themeName}
            </span>
            {wordbook.accessTier === 'paid' ? <span className="sr-only">付费词本</span> : null}
            {wordbook.publishedVersion ? (
              <Badge variant="status" data-wordbook-release="published">
                <BadgeDot tone="success" />
                <BadgeLabel>已发布 v{wordbook.publishedVersion}</BadgeLabel>
              </Badge>
            ) : (
              <Badge variant="status" data-wordbook-release="unpublished">
                <BadgeDot />
                <BadgeLabel>未发布</BadgeLabel>
              </Badge>
            )}
            {wordbook.archivedAt ? (
              <Badge variant="status">
                <BadgeDot />
                <BadgeLabel>已归档</BadgeLabel>
              </Badge>
            ) : null}
          </div>
          {wordbook.description ? (
            <p className="mt-3 line-clamp-2 wrap-anywhere text-muted-foreground">
              {wordbook.description}
            </p>
          ) : null}
        </div>

        <div className="mt-auto flex flex-col gap-2 border-t pt-3 pb-4">
          <div className="flex items-baseline justify-between gap-3">
            <p data-wordbook-summary="true" className="text-muted-foreground tabular-nums">
              {wordbook.memberCount > 0 ? (
                <>
                  已发布{' '}
                  <strong className="font-semibold text-foreground">
                    <span className="text-success">{countFormatter.format(publishedCount)}</span>
                    {' / '}
                    <span data-wordbook-metric="members">
                      {countFormatter.format(wordbook.memberCount)}
                    </span>
                  </strong>{' '}
                  个词条
                </>
              ) : (
                '等待添加词条'
              )}
            </p>
            {/* The list orders each purpose by creation, newest first. */}
            <time
              dateTime={wordbook.createdAt.toISOString()}
              className="shrink-0 text-xs text-muted-foreground tabular-nums"
            >
              创建于 {formatDate(wordbook.createdAt)}
            </time>
          </div>
          {wordbook.memberCount > 0 ? (
            <Progress
              value={publishedCount}
              max={wordbook.memberCount}
              tone="accent"
              aria-label="词本发布进度"
              aria-valuetext={`${publishedCount} / ${wordbook.memberCount} 个词条已发布`}
              className="gap-0"
            />
          ) : null}
          {readinessItems.length > 0 ? (
            <div
              data-wordbook-readiness="attention"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums"
            >
              {readinessItems.map((item) => (
                <span
                  key={item.key}
                  className={cn('whitespace-nowrap', item.key === 'failed' && 'text-destructive')}
                >
                  {countFormatter.format(item.count)} {item.label}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </Card>

      <span
        aria-hidden="true"
        data-slot="wordbook-book"
        className={cn('absolute top-0 left-6 w-30 max-sm:left-4 max-sm:w-24', liftClassName)}
        style={bookStyle}
      >
        <span data-slot="wordbook-book-board" />
        <span data-slot="wordbook-book-pages" />
        <span data-slot="wordbook-book-leaf" />
        <span data-slot="wordbook-book-cover">
          <WordbookCoverImage
            cover={wordbook.cover}
            size="card"
            loading="eager"
            className="h-full w-full rounded-none bg-transparent"
          />
          {wordbook.accessTier === 'paid' ? (
            <span data-slot="wordbook-book-paid">
              <LockKeyhole aria-hidden="true" />
              付费
            </span>
          ) : null}
        </span>
      </span>
    </>
  )

  return (
    <div
      data-slot="wordbook-card"
      data-archived={wordbook.archivedAt ? '' : undefined}
      className="relative block h-full min-w-0"
    >
      {selection ? (
        // Keyboard users select with the checkbox; clicking anywhere on the card is a shortcut.
        // biome-ignore lint/a11y/noStaticElementInteractions: the checkbox is the accessible control
        // biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox handles the keyboard
        <div
          className={cn(linkClassName, 'cursor-pointer')}
          onClick={() => selection.onSelectedChange(!selection.selected)}
        >
          {content}
        </div>
      ) : (
        <Link href={`/dashboard/wordbooks/${wordbook.id}`} className={linkClassName}>
          {content}
        </Link>
      )}

      {hasCoverActions ? (
        <div
          data-slot="wordbook-card-actions"
          className="pointer-events-none absolute top-0 left-6 z-10 flex w-30 flex-col gap-4 max-sm:left-4 max-sm:w-24"
        >
          <div aria-hidden="true" className="aspect-7/10" />
          <div className="pointer-events-auto flex gap-1.5 pointer-coarse:gap-4">
            {canEdit ? (
              <WordbookSheet
                mode="edit"
                pricing={pricing}
                wordbookId={wordbook.id}
                defaultValues={{
                  name: wordbook.name,
                  titleEn: wordbook.titleEn ?? '',
                  coverPresetKey: wordbook.coverPresetKey,
                  purposeName: wordbook.purposeName,
                  themeName: wordbook.themeName,
                  description: wordbook.description ?? '',
                  ...(canManageAccess ? { accessTier: wordbook.accessTier } : {}),
                }}
                trigger={
                  <Button
                    variant="outline"
                    className="min-w-0 flex-1"
                    aria-label={`编辑${wordbook.name}`}
                  >
                    <Pencil aria-hidden="true" data-icon="inline-start" className="max-sm:hidden" />
                    编辑
                  </Button>
                }
              />
            ) : null}
            {moreActions}
          </div>
        </div>
      ) : null}
    </div>
  )
}
