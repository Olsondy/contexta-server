import { setTimeout as delay } from 'node:timers/promises'

type WorkerLoopInput = {
  pollIntervalMs: number
  signal: AbortSignal
  processOnce: () => Promise<{ status: string }>
  waitForNextPoll?: (pollIntervalMs: number, signal: AbortSignal) => Promise<void>
}

async function abortableWait(pollIntervalMs: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(pollIntervalMs, undefined, { signal })
  } catch (error) {
    if (signal.aborted && error instanceof Error && error.name === 'AbortError') return
    throw error
  }
}

export async function runWorkerLoop(input: WorkerLoopInput): Promise<void> {
  const waitForNextPoll = input.waitForNextPoll ?? abortableWait
  while (!input.signal.aborted) {
    const result = await input.processOnce()
    if (result.status === 'idle' && !input.signal.aborted) {
      await waitForNextPoll(input.pollIntervalMs, input.signal)
    }
  }
}
