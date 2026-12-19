import { TaskStatusBadge } from '@/components/status-badges'
import { BadgeDot } from '@/components/ui/badge'
import { ProgressRoot, ProgressTrack } from '@/components/ui/progress'
import {
  type AudioExecutionOutcome,
  type audioItemCounts,
  audioOutcomeLabels,
} from '@/modules/content/tts/task-presentation'

export const audioSegments = [
  { key: 'succeeded', label: '成功', bar: 'bg-accent', tone: 'success' },
  { key: 'running', label: '生成中', bar: 'bg-accent/40', tone: 'accent' },
  { key: 'failed', label: '失败', bar: 'bg-destructive', tone: 'destructive' },
  { key: 'cancelled', label: '取消', bar: 'bg-muted-foreground/50', tone: 'neutral' },
  { key: 'queued', label: '排队', bar: '', tone: 'neutral' },
] as const

/** Segmented progress with a count per outcome; `unit` names what is counted. */
export function AudioProgress({
  counts,
  total,
  unit,
  label,
  showUnit = false,
}: {
  counts: ReturnType<typeof audioItemCounts>
  total: number
  unit: string
  label: string
  showUnit?: boolean
}) {
  const completed = counts.succeeded + counts.failed + counts.cancelled
  const percent =
    completed === total ? 100 : Math.min(99, Math.round((completed / Math.max(1, total)) * 100))
  return (
    <ProgressRoot
      value={percent}
      max={100}
      tone="accent"
      aria-label={label}
      aria-valuetext={`已处理 ${completed} / ${total} ${unit}`}
      className="min-w-0 flex-col gap-1.5 text-xs tabular-nums"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span>
          已处理 {completed} / {total}
          {showUnit ? ` ${unit}` : ''}
        </span>
        <span className="text-muted-foreground">{percent}%</span>
      </span>
      <ProgressTrack className="h-1.5">
        {audioSegments.map((segment) =>
          segment.bar && counts[segment.key] > 0 ? (
            <span
              key={segment.key}
              data-progress-segment={segment.key}
              className={`h-full shrink-0 ${segment.bar}`}
              style={{ width: `${(counts[segment.key] / Math.max(1, total)) * 100}%` }}
            />
          ) : null,
        )}
      </ProgressTrack>
      <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-muted-foreground">
        {audioSegments
          .filter((segment) => counts[segment.key] > 0)
          .map((segment) => (
            <span
              key={segment.key}
              className={`inline-flex items-center gap-1 ${segment.key === 'failed' ? 'text-destructive' : ''}`}
            >
              <BadgeDot
                tone={segment.tone}
                active={segment.key === 'running' || segment.key === 'queued'}
              />
              {segment.label} {counts[segment.key]}
            </span>
          ))}
      </span>
    </ProgressRoot>
  )
}

const outcomeStatus = {
  succeeded: 'succeeded',
  partial: 'partially_succeeded',
  failed: 'failed',
  running: 'running',
  queued: 'queued',
  cancelled: 'cancelled',
} as const

/** How one execution ended; a partial failure reads like the shared "部分成功" tone. */
export function OutcomeBadge({ outcome }: { outcome: AudioExecutionOutcome }) {
  return <TaskStatusBadge status={outcomeStatus[outcome]} label={audioOutcomeLabels[outcome]} />
}

/** Seconds between two times; an active span without an end is still timing. */
export function audioElapsed(start: Date | null | undefined, end: Date | null, active = false) {
  if (!start) return '—'
  if (!end) return active ? '计时中' : '—'
  return `${(Math.max(0, new Date(end).getTime() - new Date(start).getTime()) / 1000).toFixed(1)} 秒`
}
