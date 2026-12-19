export type AgentTurnSettlement = {
  state: 'pending' | 'settled' | 'unavailable'
  conversationId?: string
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    signal.addEventListener('abort', aborted, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}

/** Do not replace the streamed reply until both persisted finalization writes are visible. */
export async function waitForAgentTurnSettlement(
  read: () => Promise<AgentTurnSettlement>,
  signal: AbortSignal,
  timeoutMs = 30_000,
): Promise<string> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(new Error('Turn settlement timed out')), timeoutMs)
  const combined = AbortSignal.any([signal, timeout.signal])
  try {
    for (;;) {
      combined.throwIfAborted()
      const result = await untilAborted(read(), combined)
      if (result.state === 'settled' && result.conversationId) return result.conversationId
      if (result.state === 'unavailable') throw new Error('Turn settlement unavailable')
      await untilAborted(new Promise<void>((resolve) => setTimeout(resolve, 500)), combined)
    }
  } finally {
    clearTimeout(timer)
  }
}
