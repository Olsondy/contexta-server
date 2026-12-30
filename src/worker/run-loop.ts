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

type ProcessorResult = { status: string }

export function createWorkerProcessorCycle(
  processors: ReadonlyArray<() => Promise<ProcessorResult>>,
  signal: AbortSignal,
  initialIndex = 0,
  onProcessed?: (index: number, result: ProcessorResult) => void,
) {
  let next = initialIndex % processors.length
  return async (): Promise<ProcessorResult> => {
    for (let offset = 0; offset < processors.length && !signal.aborted; offset++) {
      const index = (next + offset) % processors.length
      const result = await processors[index]?.()
      if (result && result.status !== 'idle') {
        next = (index + 1) % processors.length
        onProcessed?.(index, result)
        return result
      }
    }
    return { status: 'idle' }
  }
}
