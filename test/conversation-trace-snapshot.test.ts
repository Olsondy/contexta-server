import { describe, expect, it } from 'vitest'
import {
  CONVERSATION_TRACE_PAYLOAD_LIMIT_BYTES,
  createTraceSnapshot,
} from '@/modules/content/generation/conversation-trace-snapshot'

describe('conversation trace snapshots', () => {
  it('redacts secrets, authorization headers, hidden reasoning, and mobile numbers before storage', () => {
    const snapshot = createTraceSnapshot({
      authorization: 'Bearer top-secret-token',
      nested: {
        apiKey: 'provider-key',
        upstreamCredential: 'unknown-provider-credential',
        reasoning: 'private chain of thought',
        prompt: '联系 13812345678 继续处理',
      },
      error: new Error('Bearer should-not-survive'),
    })

    expect(snapshot.state).toBe('available')
    expect(snapshot.value).toEqual({
      authorization: '[REDACTED]',
      nested: {
        apiKey: '[REDACTED]',
        upstreamCredential: '[REDACTED]',
        reasoning: '[REDACTED]',
        prompt: '联系 138****5678 继续处理',
      },
      error: { name: 'Error', message: 'Bearer [REDACTED]' },
    })
    expect(snapshot.redactions).toEqual(
      expect.arrayContaining([
        '$.authorization',
        '$.nested.apiKey',
        '$.nested.upstreamCredential',
        '$.nested.reasoning',
        '$.nested.prompt',
        '$.error.message',
      ]),
    )
  })

  it('stores a bounded preview and immutable hash when a snapshot exceeds the payload limit', () => {
    const snapshot = createTraceSnapshot({
      text: 'x'.repeat(CONVERSATION_TRACE_PAYLOAD_LIMIT_BYTES + 1),
    })

    expect(snapshot.state).toBe('truncated')
    expect(snapshot.originalBytes).toBeGreaterThan(CONVERSATION_TRACE_PAYLOAD_LIMIT_BYTES)
    expect(snapshot.storedBytes).toBeLessThan(snapshot.originalBytes)
    expect(snapshot.value).toMatchObject({
      truncated: true,
      originalHash: snapshot.hash,
      originalBytes: snapshot.originalBytes,
    })
  })
})
