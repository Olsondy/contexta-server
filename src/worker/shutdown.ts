/**
 * A terminal Ctrl+C reaches the Worker several times at once (directly, through the dev watcher and
 * through pnpm); signals this close to the first count as the same request.
 */
const DUPLICATE_SIGNAL_WINDOW_MS = 1_000

/**
 * The dev watcher asks its Worker to drain over IPC: on Windows `child.kill('SIGTERM')` ends the
 * process at once, so the Worker never sees the signal and in-flight provider calls are lost.
 */
export const WORKER_SHUTDOWN_MESSAGE = 'contexta-worker:shutdown'

export type WorkerShutdownMessage = { type: typeof WORKER_SHUTDOWN_MESSAGE; reason: string }

export function workerShutdownReason(message: unknown): string | null {
  if (typeof message !== 'object' || message === null) return null
  const { type, reason } = message as Partial<WorkerShutdownMessage>
  return type === WORKER_SHUTDOWN_MESSAGE && typeof reason === 'string' ? reason : null
}

/** Stop claiming first; interrupt active calls only after the drain deadline. */
export function createWorkerShutdown(input: {
  graceMs: number
  onInterrupt: (reason: string) => void
  now?: () => number
}) {
  const now = input.now ?? Date.now
  const intake = new AbortController()
  const execution = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let requestedAt = 0
  function interrupt(reason: string) {
    if (execution.signal.aborted) return
    clearTimeout(timer)
    input.onInterrupt(reason)
    execution.abort(new Error(reason))
  }
  return {
    intakeSignal: intake.signal,
    executionSignal: execution.signal,
    request(reason: string) {
      if (intake.signal.aborted) {
        if (now() - requestedAt < DUPLICATE_SIGNAL_WINDOW_MS) return
        interrupt(`Repeated shutdown signal: ${reason}`)
        return
      }
      requestedAt = now()
      intake.abort(new Error(reason))
      timer = setTimeout(() => interrupt('Worker drain deadline exceeded'), input.graceMs)
      timer.unref()
    },
    dispose() {
      clearTimeout(timer)
    },
  }
}
