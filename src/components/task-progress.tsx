import { BadgeDot } from '@/components/ui/badge'
import { ProgressRoot, ProgressTrack } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

/** Task states in bar order; queued work leaves the track itself showing. */
export const taskSegments = [
  { key: 'succeeded', label: '成功', bar: 'bg-accent', tone: 'success' },
  { key: 'running', label: '生成中', bar: 'bg-accent/40', tone: 'accent' },
  { key: 'failed', label: '失败', bar: 'bg-destructive', tone: 'destructive' },
  { key: 'cancelled', label: '取消', bar: 'bg-muted-foreground/50', tone: 'neutral' },
  { key: 'queued', label: '排队', bar: '', tone: 'neutral' },
] as const

// Remounted per value, so a changed number rolls up while an unchanged one stays still.
const numberClassName =
  'inline-block animate-in fade-in-0 slide-in-from-bottom-2 duration-(--duration-reveal) ease-(--ease-out)'

/** Segmented progress with a count per outcome; `unit` names what is counted. */
export function TaskProgress({
  counts,
  total,
  unit,
  label,
  showUnit = false,
}: {
  counts: Record<(typeof taskSegments)[number]['key'], number>
  total: number
  unit: string
  label: string
  showUnit?: boolean
}) {
  const completed = counts.succeeded + counts.failed + counts.cancelled
  const percent =
    completed === total ? 100 : Math.min(99, Math.round((completed / Math.max(1, total)) * 100))
  const results = taskSegments.filter((segment) => counts[segment.key] > 0)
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
        <span key={completed} className={numberClassName}>
          {`已处理 ${completed} / ${total}${showUnit ? ` ${unit}` : ''}`}
        </span>
        <span key={`${percent}%`} className={cn('text-muted-foreground', numberClassName)}>
          {percent}%
        </span>
      </span>
      <ProgressTrack className="h-1.5">
        {taskSegments.map((segment) =>
          segment.bar && counts[segment.key] > 0 ? (
            <span
              key={segment.key}
              data-progress-segment={segment.key}
              className={cn(
                'h-full shrink-0 transition-[width] duration-(--duration-progress) ease-(--ease-out) starting:w-0!',
                segment.bar,
              )}
              style={{ width: `${(counts[segment.key] / Math.max(1, total)) * 100}%` }}
            />
          ) : null,
        )}
      </ProgressTrack>
      {results.length > 0 && (
        <span className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-muted-foreground">
          {results.map((segment) => (
            <span
              key={segment.key}
              data-task-count={segment.key}
              className={cn(
                'inline-flex items-center gap-1',
                segment.key === 'failed' && 'text-destructive',
              )}
            >
              <BadgeDot
                tone={segment.tone}
                active={segment.key === 'running' || segment.key === 'queued'}
              />
              {segment.label} {counts[segment.key]}
            </span>
          ))}
        </span>
      )}
    </ProgressRoot>
  )
}
