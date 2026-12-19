import { logger } from '@/lib/logger'

/** Workers treat a running job whose lock is older than this as abandoned. */
export const JOB_LOCK_STALE_MS = 5 * 60_000
/** Failure recorded when an abandoned job has no attempts left, so no Worker can reclaim it. */
export const WORKER_LOST_EXHAUSTED_MESSAGE = 'Worker 中断且重试次数已用完'
/** Renew well inside the stale window so one slow or failed renewal does not lose the job. */
export const JOB_LOCK_RENEW_INTERVAL_MS = 60_000

/**
 * Keeps a claimed job's lock fresh while it executes and returns the function that stops it.
 * `renew` resolves false once the claim no longer owns the job; renewal then stops.
 */
export function startJobLockRenewal(input: {
  renew: () => Promise<boolean>
  context: Record<string, unknown>
}): () => void {
  let lost = false
  const timer = setInterval(() => {
    if (lost) return
    input.renew().then(
      (owned) => {
        if (owned) return
        lost = true
        logger.warn(input.context, 'Job lock was lost while running')
      },
      (error: unknown) => {
        logger.warn({ ...input.context, err: error }, 'Job lock renewal failed')
      },
    )
  }, JOB_LOCK_RENEW_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
