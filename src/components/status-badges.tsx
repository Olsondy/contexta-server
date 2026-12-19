import type { ReactNode } from 'react'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { RevisionStatus } from '@/modules/content/revision-state'
import type { LearnerAccountStatus } from '@/modules/learner-identity/contracts'

const revisionBadgeMap = {
  draft: { label: '草稿', tone: 'neutral' },
  in_review: { label: '待审核', tone: 'warning' },
  approved: { label: '已批准', tone: 'success' },
} as const

/** Compact version identity for task tables; the full state remains accessible. */
export function TaskRevisionBadge({
  status,
  revisionNumber,
}: {
  status?: RevisionStatus | null
  revisionNumber: number
}) {
  const label = status ? revisionBadgeMap[status].label : ''
  return (
    <Badge
      variant="outline"
      className="text-muted-foreground tabular-nums dark:border-border"
      aria-label={`v${revisionNumber}${label ? ` ${label}` : ''}`}
    >
      v{revisionNumber}
      {status && status !== 'draft' ? ` ${label}` : ''}
    </Badge>
  )
}

export function RevisionStatusBadge({
  status,
  revisionNumber,
}: {
  status: RevisionStatus
  revisionNumber?: number
}) {
  const config = revisionBadgeMap[status]

  return (
    <Badge variant="status">
      <BadgeDot tone={config.tone} />
      <BadgeLabel className="gap-1.5">
        {revisionNumber !== undefined && <span className="tabular-nums">v{revisionNumber}</span>}
        {config.label}
      </BadgeLabel>
    </Badge>
  )
}

/** Status text for places that already sit inside a control, such as the version selector. */
export function RevisionStatusInline({
  status,
  className,
}: {
  status: RevisionStatus
  className?: string
}) {
  const config = revisionBadgeMap[status]
  return (
    <span className={cn('flex items-center gap-1.5 font-medium text-foreground', className)}>
      <BadgeDot tone={config.tone} />
      {config.label}
    </span>
  )
}

const releaseBadgeMap = {
  draft: { label: '草稿', tone: 'neutral' },
  active: { label: '生效中', tone: 'success' },
  inactive: { label: '已停用', tone: 'neutral' },
} as const

export function ReleaseStatusBadge({ status }: { status: 'draft' | 'active' | 'inactive' }) {
  const config = releaseBadgeMap[status]

  return (
    <Badge variant="status">
      <BadgeDot tone={config.tone} />
      <BadgeLabel>{config.label}</BadgeLabel>
    </Badge>
  )
}

const learnerAccountBadgeMap = {
  active: { label: '正常', tone: 'success' },
  suspended: { label: '已停用', tone: 'neutral' },
  closurePending: { label: '待关闭', tone: 'warning' },
  closed: { label: '已关闭', tone: 'neutral' },
} as const

export function LearnerAccountStatusBadge({ status }: { status: LearnerAccountStatus }) {
  const config = learnerAccountBadgeMap[status]
  return (
    <Badge variant="status">
      <BadgeDot tone={config.tone} />
      <BadgeLabel>{config.label}</BadgeLabel>
    </Badge>
  )
}

const taskDotTones = {
  pending: 'neutral',
  queued: 'neutral',
  running: 'accent',
  succeeded: 'success',
  partially_succeeded: 'warning',
  failed: 'destructive',
  cancelled: 'neutral',
} as const

/** The caller owns the domain wording; task colors and motion stay consistent. */
export function TaskStatusBadge({
  status,
  label,
  children,
}: {
  status: keyof typeof taskDotTones
  label: string
  children?: ReactNode
}) {
  return (
    <Badge variant="status">
      <BadgeDot
        tone={taskDotTones[status]}
        active={status === 'pending' || status === 'queued' || status === 'running'}
      />
      <BadgeLabel>{label}</BadgeLabel>
      {children}
    </Badge>
  )
}
