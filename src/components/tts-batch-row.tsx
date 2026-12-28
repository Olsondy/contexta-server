'use client'

import { Layers } from 'lucide-react'
import Link from 'next/link'
import { ContentScopeCell } from '@/components/content-scope-cell'
import type { OpenDetails } from '@/components/task-details-loading'
import { TaskProgress } from '@/components/task-progress'
import { audioElapsed } from '@/components/tts-audio-status'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { TableCell, TableRow } from '@/components/ui/table'
import { formatDateTime, formatExactDateTime } from '@/lib/format'
import {
  ttsBatchAction,
  ttsBatchSource,
  ttsBatchWordCounts,
} from '@/modules/content/tts/batch-presentation'
import type { TtsJobBatchSummary, TtsJobListItem } from '@/modules/content/tts/contracts'
import { ttsJobProviderName } from '@/modules/content/tts/provider-presentation'
import { audioLatestActivity } from '@/modules/content/tts/task-presentation'

/**
 * One bulk operation as one row of the audio list (#273). It does not fold: its words live in the
 * batch drawer. Latest activity and elapsed time describe the word the batch executed last.
 */
export function TtsBatchRow({
  job,
  batch,
  href,
  onOpen,
  onRetry,
  retrying,
}: {
  job: TtsJobListItem
  batch: TtsJobBatchSummary
  href: string
  onOpen?: OpenDetails
  onRetry?: () => void
  retrying: boolean
}) {
  const source = ttsBatchSource(batch)
  const provider = ttsJobProviderName(job)
  const summary = [
    ttsBatchAction(batch),
    `${batch.wordCounts.total} 个词条`,
    batch.retryCount > 0 ? `含 ${batch.retryCount} 次重试` : null,
    batch.retryCount > 0 && job.execution ? `最近 ${provider}` : provider,
  ]
    .filter(Boolean)
    .join(' · ')
  const last = batch.lastWord
  const activity = audioLatestActivity(last ?? job)
  const lemma = last?.words[0]?.lemma
  return (
    <TableRow data-audio-batch={batch.id}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="-ml-1 size-6 shrink-0" />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
              <Badge variant="outline" className="shrink-0">
                <Layers aria-hidden="true" />
                <BadgeLabel>批量</BadgeLabel>
              </Badge>
              <Link
                href={href}
                scroll={false}
                aria-haspopup="dialog"
                aria-label={`查看批量音频任务：${source}，${ttsBatchAction(batch)}`}
                onClick={(event) => onOpen?.(event.currentTarget, event)}
                className="min-w-0 truncate font-medium underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-ring"
                title={source}
              >
                {source}
              </Link>
            </div>
            <span className="truncate text-xs text-muted-foreground" title={summary}>
              {summary}
            </span>
          </div>
        </div>
      </TableCell>
      <TableCell className="whitespace-normal">
        <ContentScopeCell scopes={batch.scopes} />
      </TableCell>
      <TableCell>
        <TaskProgress
          counts={ttsBatchWordCounts(batch)}
          total={batch.wordCounts.total}
          unit="个词条"
          showUnit
          label={`${source}执行进度`}
        />
      </TableCell>
      <TableCell className="whitespace-normal tabular-nums">
        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <span className={activity.failed ? 'text-destructive' : undefined}>
            {lemma ? (
              <span lang="en" className="ctxa-type-word font-medium">
                {lemma}{' '}
              </span>
            ) : null}
            {activity.text}
          </span>
          <time
            dateTime={activity.at.toISOString()}
            title={formatExactDateTime(activity.at)}
            className="text-muted-foreground tabular-nums"
          >
            {formatDateTime(activity.at)}
          </time>
        </div>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground tabular-nums">
        {audioElapsed(activity.latest.startedAt, activity.latest.completedAt, activity.active)}
      </TableCell>
      <TableCell className="whitespace-normal text-xs text-muted-foreground tabular-nums">
        <time className="tabular-nums" dateTime={new Date(job.createdAt).toISOString()}>
          {formatDateTime(job.createdAt)}
        </time>
      </TableCell>
      <TableCell className="text-right">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onRetry && batch.wordCounts.failed > 0 ? (
            <Button
              variant="outline"
              size="sm"
              disabled={retrying || !job.retryJobIds?.length}
              onClick={onRetry}
            >
              重试失败词条（{batch.wordCounts.failed}）
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            render={
              <Link
                href={href}
                scroll={false}
                aria-haspopup="dialog"
                aria-label={`查看 ${source} 的批量音频任务`}
                onClick={(event) => onOpen?.(event.currentTarget, event)}
              />
            }
          >
            查看
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}
