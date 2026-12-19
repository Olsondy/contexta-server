import { describe, expect, it } from 'vitest'
import {
  estimateProviderRequestTokens,
  generationCallTokenUsage,
  generationCallUnreachable,
  generationScopeTokenLimitExceeded,
  providerUnreachableDeferralMs,
} from '@/modules/content/generation/execution-limits'

describe('content generation execution token limits', () => {
  it('uses measured tokens for completed calls and reservations for unknown usage', () => {
    const calls = [
      {
        status: 'succeeded',
        inputTokens: 120,
        outputTokens: 180,
        metadata: { reservedTokens: 1_000 },
      },
      {
        status: 'running',
        inputTokens: null,
        outputTokens: null,
        metadata: { reservedTokens: 500 },
      },
    ]

    expect(
      generationScopeTokenLimitExceeded(calls, {
        reservedTokens: 200,
        maxTokens: 1_001,
      }),
    ).toBe(false)
    expect(
      generationScopeTokenLimitExceeded(calls, {
        reservedTokens: 202,
        maxTokens: 1_001,
      }),
    ).toBe(true)
  })

  it('keeps the token reservation when a completed call omits usage facts', () => {
    expect(
      generationScopeTokenLimitExceeded(
        [
          {
            status: 'succeeded',
            inputTokens: null,
            outputTokens: null,
            metadata: { reservedTokens: 900 },
          },
        ],
        { reservedTokens: 101, maxTokens: 1_000 },
      ),
    ).toBe(true)
  })

  it('estimates the complete Provider request, including system policy and structured input', () => {
    const request = {
      maxOutputTokens: 100,
      systemPolicy: { content: 's'.repeat(400) },
      prompt: { content: 'p'.repeat(400) },
      input: { generationInput: { sourceText: 'i'.repeat(400) } },
    }

    expect(estimateProviderRequestTokens(request)).toBe(
      100 + Math.ceil((800 + Buffer.byteLength(JSON.stringify(request.input), 'utf8')) / 4),
    )
  })

  it('uses a stored reservation when recovered call usage is unknown', () => {
    expect(
      generationCallTokenUsage({
        status: 'unknown',
        inputTokens: null,
        outputTokens: null,
        metadata: { reservedTokens: 700 },
      }),
    ).toBe(700)
  })

  it('counts no tokens for a call that never reached the Provider', () => {
    const call = {
      status: 'failed',
      inputTokens: null,
      outputTokens: null,
      metadata: { reservedTokens: 4_000, providerUnreachable: true },
    }

    expect(generationCallUnreachable(call)).toBe(true)
    expect(generationCallTokenUsage(call)).toBe(0)
    expect(
      generationScopeTokenLimitExceeded([call], { reservedTokens: 100, maxTokens: 1_000 }),
    ).toBe(false)
  })

  it('waits longer for each unreachable call in a row, up to five minutes', () => {
    expect(providerUnreachableDeferralMs(1)).toBe(30_000)
    expect(providerUnreachableDeferralMs(2)).toBe(60_000)
    expect(providerUnreachableDeferralMs(4)).toBe(240_000)
    expect(providerUnreachableDeferralMs(5)).toBe(300_000)
    expect(providerUnreachableDeferralMs(50)).toBe(300_000)
  })
})
