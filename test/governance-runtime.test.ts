import { beforeAll, describe, expect, it } from 'vitest'

let runtime: typeof import('@/modules/content/generation/governance-runtime')

beforeAll(async () => {
  process.env.DATABASE_URL ??= 'postgres://contexta:contexta@127.0.0.1:5432/contexta'
  process.env.BETTER_AUTH_SECRET ??= 'governance-runtime-unit-secret-32-chars'
  runtime = await import('@/modules/content/generation/governance-runtime')
})

describe('governed Provider runtime boundaries', () => {
  it('allows fallback only for explicit infrastructure failures', () => {
    expect(
      runtime.fallbackCategory(Object.assign(new Error('rate limited'), { status: 429 })),
    ).toBe('rate_limit')
    expect(runtime.fallbackCategory(new TypeError('fetch failed'))).toBe('provider_unavailable')
    expect(runtime.fallbackCategory(new SyntaxError('invalid JSON'))).toBeNull()
    expect(runtime.fallbackCategory(new Error('database write failed'))).toBeNull()
  })

  it('keeps cost unknown when a supported cache token category is not reported', () => {
    const request = {
      supplierRequestId: 'supplier-1',
      model: 'model-1',
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: null,
      cacheWriteTokens: 0,
      reasoningTokens: null,
      finishReason: 'stop',
    }
    const price = {
      inputCostMicros: 1_000_000,
      outputCostMicros: 2_000_000,
      cacheReadCostMicros: 100_000,
      cacheWriteCostMicros: 200_000,
      unitTokens: 1_000_000,
    } as Parameters<typeof runtime.actualCostMicros>[1]
    const model = {
      capabilities: {
        structuredOutput: true,
        toolCalling: true,
        streaming: true,
        cacheReadTokens: true,
        cacheWriteTokens: true,
      },
    } as Parameters<typeof runtime.actualCostMicros>[2]

    expect(runtime.actualCostMicros(request, price, model)).toBeNull()
    expect(runtime.actualCostMicros({ ...request, cacheReadTokens: 0 }, price, model)).toBe(140)
  })
})
