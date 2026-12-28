import { TaskStatusBadge } from '@/components/status-badges'
import {
  type AudioExecutionOutcome,
  audioOutcomeLabels,
} from '@/modules/content/tts/task-presentation'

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
