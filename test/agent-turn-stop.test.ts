import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitForAgentTurnSettlement } from '@/components/agent/agent-turn-stop'

afterEach(() => {
  vi.useRealTimers()
})

describe('stopped Turn recovery', () => {
  it('waits for persisted finalization and recovers a new conversation without its response header', async () => {
    vi.useFakeTimers()
    const read = vi
      .fn()
      .mockResolvedValueOnce({ state: 'pending' })
      .mockResolvedValueOnce({ state: 'pending', conversationId: 'new-conversation' })
      .mockResolvedValueOnce({ state: 'settled', conversationId: 'new-conversation' })
    const result = waitForAgentTurnSettlement(read, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(result).resolves.toBe('new-conversation')
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('rejects an unconfirmed stop after a bounded wait, including a stalled status request', async () => {
    vi.useFakeTimers()
    const read = vi.fn(() => new Promise<never>(() => {}))
    const result = waitForAgentTurnSettlement(read, new AbortController().signal, 1_000)
    const rejected = expect(result).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(1_000)
    await rejected
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('ignores a late status response after leaving the conversation', async () => {
    const controller = new AbortController()
    let resolveRead: ((value: { state: 'settled'; conversationId: string }) => void) | undefined
    const read = vi.fn(
      () =>
        new Promise<{ state: 'settled'; conversationId: string }>((resolve) => {
          resolveRead = resolve
        }),
    )
    const result = waitForAgentTurnSettlement(read, controller.signal)
    const rejected = expect(result).rejects.toThrow('Left conversation')
    controller.abort(new Error('Left conversation'))
    resolveRead?.({ state: 'settled', conversationId: 'old-conversation' })
    await rejected
    expect(read).toHaveBeenCalledTimes(1)
  })
})
