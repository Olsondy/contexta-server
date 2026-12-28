'use client'

import Link from 'next/link'
import type { OpenDetails } from '@/components/task-details-loading'
import { audioElapsed, OutcomeBadge } from '@/components/tts-audio-status'
import { Badge, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatExactDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { TtsJobListItem } from '@/modules/content/tts/contracts'
import {
  type AudioExecutionOutcome,
  audioExecutionOutcome,
  audioExecutionScope,
  audioExecutionTitle,
} from '@/modules/content/tts/task-presentation'

type AudioDetailHref = (jobId: string, revisionId?: string | null, attemptId?: string) => string

/** The timeline node: the newest execution is accented, failures keep their own tone. */
export function ExecutionNode({
  outcome,
  latest,
}: {
  outcome: AudioExecutionOutcome
  latest: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative z-10 size-2 shrink-0 rounded-full border-[1.5px]',
        outcome === 'failed'
          ? 'border-destructive bg-destructive'
          : outcome === 'partial'
            ? 'border-warning bg-warning'
            : latest
              ? 'border-accent bg-accent ring-3 ring-accent/20'
              : 'border-muted-foreground/40 bg-card',
      )}
    />
  )
}

/** The rail between nodes; the newest row starts it and the oldest ends it. */
function ExecutionRail({ first, last }: { first: boolean; last: boolean }) {
  if (first && last) return null
  return (
    <span
      aria-hidden="true"
      className={cn(
        'absolute left-[calc(0.75rem+4px)] w-px -translate-x-1/2 bg-border',
        first ? 'top-1/2 bottom-0' : last ? 'top-0 bottom-1/2' : 'inset-y-0',
      )}
    />
  )
}

/**
 * One version's executions as a timeline: why each ran, what it covered and how it ended. Only the
 * lightweight summaries loaded with the list are used; item details live in the detail drawer.
 */
export function TtsTaskAttempts({
  job,
  detailHref,
  onOpen,
}: {
  job: TtsJobListItem
  detailHref: AudioDetailHref
  onOpen?: OpenDetails
}) {
  const attempts = job.attempts?.length ? job.attempts : [job]
  const open = (row: HTMLTableRowElement) =>
    row.querySelector<HTMLAnchorElement>('[data-attempt-link]')?.click()
  return (
    <section
      aria-label="历次执行记录"
      className="min-w-0 overflow-hidden rounded-lg border bg-card"
    >
      <div className="flex items-center justify-between gap-3 border-b px-3 py-2 text-xs">
        <span className="text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground">执行记录</span> · {attempts.length} 次
        </span>
        <Button
          variant="link"
          size="sm"
          render={
            <Link
              href={detailHref(job.id, job.taskRevisionId)}
              scroll={false}
              aria-haspopup="dialog"
              onClick={(event) => onOpen?.(event.currentTarget, event)}
            />
          }
        >
          查看完整音频明细
        </Button>
      </div>
      <Table className="min-w-4xl table-fixed">
        <TableCaption className="sr-only">历次执行记录</TableCaption>
        <colgroup>
          <col className="w-[17%]" />
          <col className="w-[23%]" />
          <col className="w-[14%]" />
          <col className="w-[14%]" />
          <col className="w-[9%]" />
          <col className="w-[15%]" />
          <col className="w-[8%]" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>执行记录</TableHead>
            <TableHead>本次范围</TableHead>
            <TableHead>语音服务</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>耗时</TableHead>
            <TableHead>执行时间</TableHead>
            <TableHead className="text-right">明细</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {attempts.map((attempt, index) => {
            const title = audioExecutionTitle(attempt, attempts.length - index)
            const outcome = audioExecutionOutcome(attempt)
            const scope = audioExecutionScope(attempt, job.itemCount)
            return (
              <TableRow
                key={attempt.id}
                tabIndex={0}
                aria-label={`查看${title}的音频明细`}
                className="cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={(event) => {
                  if (!(event.target as HTMLElement).closest('a,button')) open(event.currentTarget)
                }}
                onKeyDown={(event) => {
                  if (
                    event.target === event.currentTarget &&
                    (event.key === 'Enter' || event.key === ' ')
                  ) {
                    event.preventDefault()
                    open(event.currentTarget)
                  }
                }}
              >
                <TableCell className="relative whitespace-normal">
                  <ExecutionRail first={index === 0} last={index === attempts.length - 1} />
                  <span className="flex items-center gap-2 pl-1">
                    <ExecutionNode outcome={outcome} latest={index === 0} />
                    <span className="font-medium">{title}</span>
                    {index === 0 && attempts.length > 1 ? (
                      <Badge variant="secondary">
                        <BadgeLabel>最新</BadgeLabel>
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="whitespace-normal">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="wrap-anywhere">{scope.text}</span>
                    {scope.badge ? (
                      <Badge variant="outline" className="tabular-nums">
                        <BadgeLabel>{scope.badge}</BadgeLabel>
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="whitespace-normal text-muted-foreground wrap-anywhere">
                  {attempt.providerName || '未选择语音服务'}
                </TableCell>
                <TableCell>
                  <OutcomeBadge outcome={outcome} />
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  {audioElapsed(
                    attempt.startedAt,
                    attempt.completedAt,
                    outcome === 'running' || outcome === 'queued',
                  )}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground tabular-nums">
                  {formatExactDateTime(attempt.createdAt)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    render={
                      <Link
                        data-attempt-link
                        href={detailHref(job.id, job.taskRevisionId, attempt.id)}
                        scroll={false}
                        aria-haspopup="dialog"
                        aria-label={`查看${title}的音频明细`}
                        onClick={(event) => onOpen?.(event.currentTarget, event)}
                      />
                    }
                  >
                    明细
                  </Button>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </section>
  )
}
