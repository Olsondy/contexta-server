import { describe, expect, it, vi } from 'vitest'
import { runWorkerLoop } from '@/worker/run-loop'
import { createWorkerShutdown } from '@/worker/shutdown'

describe('worker run loop', () => {
  it('waits after an idle poll instead of busy looping', async () => {
    const controller = new AbortController()
    let polls = 0
    let waits = 0

    await runWorkerLoop({
      pollIntervalMs: 1_000,
      signal: controller.signal,
      async processOnce() {
        polls += 1
        return { status: 'idle' }
      },
      async waitForNextPoll() {
        waits += 1
        controller.abort()
      },
    })

    expect({ polls, waits }).toEqual({ polls: 1, waits: 1 })
  })

  it('does not start work when shutdown was already requested', async () => {
    const controller = new AbortController()
    controller.abort()
    let polls = 0

    await runWorkerLoop({
      pollIntervalMs: 1_000,
      signal: controller.signal,
      async processOnce() {
        polls += 1
        return { status: 'idle' }
      },
    })

    expect(polls).toBe(0)
  })
})

describe('worker shutdown', () => {
  it('drains active work and stops claiming without aborting its request', async () => {
    const shutdown = createWorkerShutdown({ graceMs: 10_000, onInterrupt: vi.fn() })
    let polls = 0
    let completed = false
    await runWorkerLoop({
      signal: shutdown.intakeSignal,
      pollIntervalMs: 1_000,
      async processOnce() {
        polls++
        shutdown.request('SIGTERM')
        await Promise.resolve()
        expect(shutdown.executionSignal.aborted).toBe(false)
        completed = true
        return { status: 'succeeded' }
      },
    })
    shutdown.dispose()
    expect({ polls, completed }).toEqual({ polls: 1, completed: true })
  })

  it('interrupts only at the drain deadline and does not leave timers after completion', async () => {
    vi.useFakeTimers()
    try {
      const interrupted = vi.fn()
      const shutdown = createWorkerShutdown({ graceMs: 10_000, onInterrupt: interrupted })
      shutdown.request('SIGTERM')
      await vi.advanceTimersByTimeAsync(9_999)
      expect(shutdown.executionSignal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(shutdown.executionSignal.aborted).toBe(true)
      expect(interrupted).toHaveBeenCalledTimes(1)
      shutdown.dispose()
      const finished = createWorkerShutdown({ graceMs: 10_000, onInterrupt: interrupted })
      finished.request('SIGTERM')
      finished.dispose()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(interrupted).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('allows a later second signal to interrupt without waiting for the deadline', () => {
    let clock = 0
    const shutdown = createWorkerShutdown({ graceMs: 10_000, onInterrupt() {}, now: () => clock })
    shutdown.request('SIGINT')
    // One Ctrl+C arrives directly, through the dev watcher and through pnpm.
    shutdown.request('SIGINT')
    shutdown.request('SIGINT')
    expect(shutdown.executionSignal.aborted).toBe(false)
    clock = 1_000
    shutdown.request('SIGINT')
    expect(shutdown.executionSignal.aborted).toBe(true)
    shutdown.dispose()
  })
})
