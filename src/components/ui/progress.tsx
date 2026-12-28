'use client'

import { Progress as ProgressPrimitive } from '@base-ui/react/progress'

import { cn } from '@/lib/utils'

type ProgressTone = 'default' | 'accent' | 'success' | 'danger'

function ProgressRoot({
  className,
  tone = 'default',
  ...props
}: ProgressPrimitive.Root.Props & { tone?: ProgressTone }) {
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      data-tone={tone}
      className={cn(
        'flex flex-wrap gap-3',
        // ProgressValue 百分比数字跟随状态色，由父节点 data-tone 驱动，组件内部维护不需页面覆写
        '[&[data-tone=success]_[data-slot=progress-value]]:text-success',
        '[&[data-tone=danger]_[data-slot=progress-value]]:text-destructive',
        '[&[data-tone=accent]_[data-slot=progress-value]]:text-accent',
        className,
      )}
      {...props}
    />
  )
}

function Progress({
  className,
  children,
  value,
  tone = 'default',
  ...props
}: ProgressPrimitive.Root.Props & { tone?: ProgressTone }) {
  return (
    <ProgressRoot value={value} tone={tone} className={className} {...props}>
      {children}
      <ProgressTrack>
        <ProgressIndicator tone={tone} />
      </ProgressTrack>
    </ProgressRoot>
  )
}

function ProgressTrack({ className, ...props }: ProgressPrimitive.Track.Props) {
  return (
    <ProgressPrimitive.Track
      className={cn(
        'relative flex h-1 w-full items-center overflow-x-hidden rounded-full bg-muted',
        className,
      )}
      data-slot="progress-track"
      {...props}
    />
  )
}

function ProgressIndicator({
  className,
  tone = 'default',
  ...props
}: ProgressPrimitive.Indicator.Props & { tone?: ProgressTone }) {
  return (
    <ProgressPrimitive.Indicator
      data-slot="progress-indicator"
      className={cn(
        'h-full transition-[width] duration-(--duration-normal) ease-(--ease-out) motion-reduce:transition-none',
        tone === 'accent'
          ? 'bg-accent'
          : tone === 'success'
            ? 'bg-success'
            : tone === 'danger'
              ? 'bg-destructive'
              : 'bg-primary',
        className,
      )}
      {...props}
    />
  )
}

function ProgressLabel({ className, ...props }: ProgressPrimitive.Label.Props) {
  return (
    <ProgressPrimitive.Label
      className={cn('text-sm font-medium', className)}
      data-slot="progress-label"
      {...props}
    />
  )
}

function ProgressValue({ className, ...props }: ProgressPrimitive.Value.Props) {
  return (
    <ProgressPrimitive.Value
      className={cn('ml-auto text-sm text-muted-foreground tabular-nums', className)}
      data-slot="progress-value"
      {...props}
    />
  )
}

/** Compact part-to-whole progress; the root owns the accessible value and label. */
function ProgressPie({
  value,
  className,
  ...props
}: Omit<ProgressPrimitive.Root.Props, 'value' | 'max' | 'children'> & { value: number }) {
  const percent = Math.max(0, Math.min(100, value))
  return (
    <ProgressRoot
      value={percent}
      max={100}
      tone="accent"
      className={cn('shrink-0', className)}
      {...props}
    >
      <span
        data-slot="progress-pie"
        aria-hidden="true"
        className="size-5.5 rounded-full border-3 border-card ring-1 ring-border"
        style={{
          background: `conic-gradient(var(--accent) ${percent}%, var(--border) 0)`,
        }}
      />
    </ProgressRoot>
  )
}

export {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressPie,
  ProgressRoot,
  type ProgressTone,
  ProgressTrack,
  ProgressValue,
}
