import { describe, expect, it, vi } from 'vitest'

import {
  OpenAiCompatibleSchemeAgentProvider,
  type SchemeProviderInvocationObserver,
} from '@/modules/content/generation/scheme-chat-provider'

const reply = JSON.stringify({
  schemaVersion: 'agent-turn-output.v1',
  responseText: '已记录需求。',
  factObservations: [],
  unsupportedRequests: [],
})

function chunk(delta: Record<string, unknown>, finishReason: string | null = null) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-timing',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'timing-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A fake OpenAI-compatible endpoint whose headers and stream body arrive on a schedule. */
function scheduledFetch(input: {
  headersAfterMs: number | null
  contentAfterMs: number | null
}): typeof fetch {
  return (async (_url, init) => {
    const signal = init?.signal ?? undefined
    if (input.headersAfterMs === null) {
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    }
    await sleep(input.headersAfterMs)
    const encoder = new TextEncoder()
    const contentAfterMs = input.contentAfterMs
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        if (contentAfterMs === null) {
          signal?.addEventListener('abort', () => controller.error(signal.reason))
          return
        }
        await sleep(contentAfterMs)
        controller.enqueue(encoder.encode(chunk({ role: 'assistant', content: reply })))
        controller.enqueue(encoder.encode(chunk({}, 'stop')))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
}

function observer() {
  const timings: Array<{ responseHeadersMs?: number; firstContentMs?: number }> = []
  const value: SchemeProviderInvocationObserver = {
    start: vi.fn(async () => ({})),
    requestStarted: vi.fn(async () => {}),
    requestCompleted: vi.fn(async () => {}),
    requestTiming: vi.fn(async (_context, timing) => {
      const { sdkCallId: _sdkCallId, ...arrived } = timing
      timings.push(arrived)
    }),
    complete: vi.fn(async () => ({ providerCallIds: [], costMicros: null })),
    fail: vi.fn(async () => {}),
  }
  return { value, timings }
}

function provider(
  fetcher: typeof fetch,
  value: SchemeProviderInvocationObserver,
  timeoutMs = 5_000,
) {
  return new OpenAiCompatibleSchemeAgentProvider(
    {
      baseUrl: 'https://compatible-proxy.example.test/v1',
      apiKey: 'compatible-secret',
      model: 'timing-model',
      providerName: 'timing-proxy',
      timeoutMs,
      maxToolRounds: 1,
    },
    fetcher,
    undefined,
    value,
  )
}

const input = {
  message: '设计方案',
  conversation: [],
  compiledRequest: {
    schemaVersion: 'compiled-agent-turn.v1' as const,
    provenance: {
      configuration: {
        schemaVersion: 'agent-configuration-ref.v1' as const,
        configurationHash: 'a'.repeat(64),
        definition: { version: 'content-operations-definition.v1' as const, hash: 'f'.repeat(64) },
        copyVersions: [{ scope: 'agent', versionId: null, version: null, contentHash: null }],
        platformPolicy: { version: 'platform.v1', hash: 'b'.repeat(64) },
        domainPolicy: { version: 'domain.v1', hash: 'c'.repeat(64) },
      },
      promptVersionId: 'test-prompt-pack.v1',
      platformPolicy: { version: 'platform.v1', hash: 'b'.repeat(64) },
      domainPolicy: { version: 'domain.v1', hash: 'c'.repeat(64) },
    },
    system: 'Return JSON.',
    messages: [{ role: 'user' as const, content: '设计方案' }],
    allowedTools: [],
    repairPrompt: { template: '{{candidate}}', variableAllowlist: ['candidate'] },
    responseSchemaVersion: 'agent-turn-output.v1' as const,
    inputHash: 'd'.repeat(64),
    renderedPromptHash: 'e'.repeat(64),
  },
}

describe('scheme Chat Agent Provider first-response timing', () => {
  it('reports response headers and the first content chunk once each, in arrival order', async () => {
    const { value, timings } = observer()

    await provider(scheduledFetch({ headersAfterMs: 30, contentAfterMs: 40 }), value).analyze(
      input,
      { execute: vi.fn(async () => ({})) },
    )

    expect(timings).toHaveLength(2)
    const [headers, content] = timings
    expect(headers?.responseHeadersMs).toBeGreaterThanOrEqual(25)
    expect(content?.firstContentMs).toBeGreaterThanOrEqual((headers?.responseHeadersMs ?? 0) + 30)
  })

  it('keeps the response-header time when a stream stalls until the timeout', async () => {
    const { value, timings } = observer()

    await expect(
      provider(scheduledFetch({ headersAfterMs: 20, contentAfterMs: null }), value, 300).analyze(
        input,
        { execute: vi.fn(async () => ({})) },
      ),
    ).rejects.toThrow()

    expect(timings).toEqual([{ responseHeadersMs: expect.any(Number) }])
    expect(value.fail).toHaveBeenCalled()
  })

  it('reports nothing when the upstream never answers before the timeout', async () => {
    const { value, timings } = observer()

    await expect(
      provider(scheduledFetch({ headersAfterMs: null, contentAfterMs: null }), value, 200).analyze(
        input,
        { execute: vi.fn(async () => ({})) },
      ),
    ).rejects.toThrow()

    expect(timings).toEqual([])
    expect(value.fail).toHaveBeenCalled()
  })
})
