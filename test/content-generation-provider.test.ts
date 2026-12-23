import { APICallError } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { isProviderUnreachableError } from '@/modules/content/generation/provider-reachability'

vi.mock('@/db/client', () => ({ db: {} }))

import type { ProviderGenerationRequest } from '@/modules/content/generation/adapter'
import { cliBridgeGenerateResponseSchema } from '@/modules/content/generation/cli-bridge-client'
import {
  type ContentGenerationProviderDependencies,
  estimateContentProviderCostMicros,
  GovernedContentGenerationProvider,
  normalizeContentProviderError,
  parseStructuredContentCandidate,
} from '@/modules/content/generation/content-generation-provider'

const providerVersionId = '00000000-0000-4000-8000-000000000001'
const modelVersionId = '00000000-0000-4000-8000-000000000002'

function request(): ProviderGenerationRequest {
  return {
    callId: '00000000-0000-4000-8000-000000000003',
    operation: 'content_generate',
    providerVersionId,
    modelVersionId,
    protocol: 'openai-compatible',
    model: 'content-model-v1',
    temperature: 0,
    timeoutMs: 180_000,
    maxOutputTokens: 16_384,
    expectedSchema: 'generated-content.v1',
    systemPolicy: { version: 'platform.v1', content: 'Code-owned policy.' },
    prompt: {
      versionId: 'content-task.v1',
      content: 'Frozen configured task prompt for lemma ubiquitous.',
    },
    input: {
      contentInput: {
        word: { lemma: 'ubiquitous', normalizedLemma: 'ubiquitous', selectedSenseHints: [] },
        scheme: {
          goal: 'Generate one complete training package',
          targetPurposes: ['toefl'],
          contentRules: {
            examplesPerSense: 2,
            anchorReading: { minWords: 100, maxWords: 150, minParagraphs: 2, maxParagraphs: 3 },
            questionBlueprint: {
              readingSingleChoice: 4,
              vocabularySingleChoice: 4,
              readingTrueFalse: 1,
              vocabularyTrueFalse: 1,
            },
            contentLanguage: 'en',
            translationLanguage: 'zh-CN',
            difficulty: 'B2',
            anchorReadingCount: 1,
            transferContextsPerSense: 1,
            scenes: ['campus'],
            analysis: { keyPoints: true, sense: true, usage: true },
          },
        },
        approvedContexts: [],
      },
    },
  }
}

function frozenProvider() {
  return {
    provider: {
      id: providerVersionId,
      code: 'provider-a',
      protocol: 'openai-compatible' as const,
      baseUrl: 'https://provider.example/v1',
      encryptedApiKey: 'encrypted-secret',
    },
    model: {
      id: modelVersionId,
      providerVersionId,
      supplierModelId: 'content-model-v1',
      capabilities: {
        structuredOutput: true,
        toolCalling: false,
        streaming: false,
        cacheReadTokens: false,
        cacheWriteTokens: false,
      },
    },
    price: {
      id: '00000000-0000-4000-8000-000000000004',
      currency: 'USD',
      unitTokens: 1_000_000,
      inputCostMicros: 2_000_000,
      outputCostMicros: 8_000_000,
      cacheReadCostMicros: null,
      cacheWriteCostMicros: null,
    },
  }
}

describe('governed content generation Provider', () => {
  it('accepts a JSON object encoded once more as a provider string', () => {
    const object = {
      schemaVersion: 'generated-content.v1',
      lexical: { lemma: 'coherent' },
    }
    const encoded = JSON.stringify(`结果如下：\n\`\`\`json\n${JSON.stringify(object)}\n\`\`\``)

    expect(parseStructuredContentCandidate(encoded).value).toEqual(object)
  })

  it('decodes deeply nested JSON strings within the defensive limit', () => {
    const object = { schemaVersion: 'generated-content.v1' }
    let encoded = JSON.stringify(object)
    for (let depth = 0; depth < 16; depth += 1) encoded = JSON.stringify(encoded)

    expect(parseStructuredContentCandidate(encoded).value).toEqual(object)
  })

  it('decodes an escaped JSON object when a compatible proxy drops its outer quotes', () => {
    const escapedWithoutOuterQuotes = String.raw`{\"schemaVersion\":\"generated-content.v1\"}`

    expect(parseStructuredContentCandidate(escapedWithoutOuterQuotes).value).toEqual({
      schemaVersion: 'generated-content.v1',
    })
  })

  it('repairs unescaped explanatory quotes inside an otherwise valid JSON string value', () => {
    const malformed =
      '{"relation":"antonym","note":"explicit 意为"明确表达的"，与 implicit 的"隐含的"含义相对。"}'

    expect(parseStructuredContentCandidate(malformed).value).toEqual({
      relation: 'antonym',
      note: 'explicit 意为"明确表达的"，与 implicit 的"隐含的"含义相对。',
    })
  })

  it('repairs a container closed with the other kind of bracket', () => {
    const malformed =
      '{"questions":[{"key":"q1","support":{"note":"保留 ] 与 } 字符"}],{"key":"q2","answer":true}]}'

    expect(parseStructuredContentCandidate(malformed)).toEqual({
      value: {
        questions: [
          { key: 'q1', support: { note: '保留 ] 与 } 字符' } },
          { key: 'q2', answer: true },
        ],
      },
      syntaxRepairs: [{ kind: 'closer_replaced', depth: 0, offset: 58, from: ']', to: '}' }],
    })
  })

  it('keeps a truncated object as unparsed text instead of completing it', () => {
    const truncated = '{"questions":[{"key":"q1"}'

    expect(parseStructuredContentCandidate(truncated)).toEqual({
      value: truncated,
      syntaxRepairs: [],
    })
  })

  it('uses the frozen database route and sends one complete structured invocation', async () => {
    const invocations: Array<Record<string, unknown>> = []
    const dependencies: ContentGenerationProviderDependencies = {
      loadFrozenProvider: vi.fn(async () => frozenProvider()),
      decryptApiKey: vi.fn(() => 'decrypted-api-key'),
      invokeStructuredContent: vi.fn(async (invocation) => {
        invocations.push(invocation)
        return {
          value: { schemaVersion: 'generated-content.v1' },
          syntaxRepairs: [],
          responseText: null,
          schemaValidated: true,
          supplierRequestId: 'supplier-request-1',
          finishReason: 'stop',
          usage: {
            inputTokens: 1_000,
            outputTokens: 500,
            cacheTokens: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            reasoningTokens: null,
          },
          responseModel: 'resolved-content-model',
        }
      }),
      now: (() => {
        const times = [new Date('2026-09-04T00:00:00.000Z'), new Date('2026-09-04T00:00:02.500Z')]
        return () => times.shift() ?? new Date('2026-09-04T00:00:02.500Z')
      })(),
    }
    const result = await new GovernedContentGenerationProvider(dependencies).generate(request(), {})

    expect(invocations).toHaveLength(1)
    expect(invocations[0]).toMatchObject({
      protocol: 'openai-compatible',
      baseUrl: 'https://provider.example/v1',
      apiKey: 'decrypted-api-key',
      providerName: 'provider-a',
      model: 'content-model-v1',
      maxOutputTokens: 16_384,
      timeoutMs: 180_000,
    })
    expect(invocations[0]?.system).toContain('Code-owned policy.')
    expect(invocations[0]?.system).toContain('"const":"generated-content.v1"')
    expect(invocations[0]?.system).toContain('"const":"lexical-output.v1"')
    expect(invocations[0]?.system).toContain('实际英文正文写到 120–140 个')
    expect(invocations[0]?.system).toContain('不要生成或评估学习优先级')
    // Validation rejects this wording without a repair, so the prompt has to name it (ADR 0121).
    expect(invocations[0]?.system).toContain('不要对草稿、修订版本、内容或 Release')
    expect(invocations[0]?.system).not.toContain('不得提及 prompt')
    expect(invocations[0]?.system).not.toContain('targetPurposes=["toefl"]')
    expect(invocations[0]?.prompt).toBe('Frozen configured task prompt for lemma ubiquitous.')
    expect(invocations[0]?.prompt).not.toContain('contentInput')
    expect(invocations[0]?.prompt).not.toContain('encrypted-secret')
    expect(result).toMatchObject({
      provider: 'provider-a',
      model: 'resolved-content-model',
      supplierRequestId: 'supplier-request-1',
      latencyMs: 2_500,
      billedCostMicros: 6_000,
      billedCurrency: 'USD',
      costSource: 'estimated',
      metadata: {
        responseModel: 'resolved-content-model',
        structuredOutputRequested: true,
        schemaValidated: true,
      },
    })
  })

  it('records when response headers arrive and leaves the first chunk empty without streaming', async () => {
    const clock = [
      new Date('2026-09-04T00:00:00.000Z'),
      new Date('2026-09-04T00:00:01.200Z'),
      new Date('2026-09-04T00:00:03.000Z'),
    ]
    const result = await new GovernedContentGenerationProvider({
      loadFrozenProvider: vi.fn(async () => frozenProvider()),
      decryptApiKey: vi.fn(() => 'decrypted-api-key'),
      invokeStructuredContent: vi.fn(async (invocation) => {
        invocation.onResponseHeaders?.()
        invocation.onResponseHeaders?.()
        return {
          value: { schemaVersion: 'generated-content.v1' },
          syntaxRepairs: [],
          responseText: null,
          schemaValidated: true,
          supplierRequestId: null,
          finishReason: 'stop',
          usage: {
            inputTokens: 1,
            outputTokens: 1,
            cacheTokens: null,
            cacheReadTokens: null,
            cacheWriteTokens: null,
            reasoningTokens: null,
          },
          responseModel: 'content-model-v1',
        }
      }),
      now: () => clock.shift() ?? new Date('2026-09-04T00:00:03.000Z'),
    }).generate(request(), {})

    expect(result).toMatchObject({
      responseHeadersMs: 1_200,
      firstContentMs: null,
      latencyMs: 3_000,
    })
  })

  it('keeps the response-header time on a call that later times out', async () => {
    const clock = [new Date('2026-09-04T00:00:00.000Z'), new Date('2026-09-04T00:00:00.800Z')]
    const failure = new GovernedContentGenerationProvider({
      loadFrozenProvider: vi.fn(async () => frozenProvider()),
      decryptApiKey: vi.fn(() => 'decrypted-api-key'),
      invokeStructuredContent: vi.fn(async (invocation) => {
        invocation.onResponseHeaders?.()
        throw new Error('Request timed out')
      }),
      now: () => clock.shift() ?? new Date('2026-09-04T00:00:00.800Z'),
    }).generate(request(), {})

    await expect(failure).rejects.toMatchObject({
      name: 'ProviderGenerationError',
      category: 'timeout',
      responseHeadersMs: 800,
    })
  })

  it.each([
    { content: '{"unfinished":', type: 'string', syntaxValid: false, repairs: null },
    { content: '', type: 'string', syntaxValid: false, repairs: null },
    { content: '{"lexical":"invalid"}', type: 'object', syntaxValid: null, repairs: null },
    {
      content: '{"lexical":["invalid"}}',
      type: 'object',
      syntaxValid: null,
      repairs: [{ kind: 'closer_replaced', offset: 21, from: '}', to: ']', depth: 0 }],
    },
  ])('records bounded diagnostics for an invalid Chat response ($type)', async (candidate) => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: 'chatcmpl-invalid-content',
        object: 'chat.completion',
        created: 0,
        model: 'content-model-v1',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: candidate.content },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 240, total_tokens: 360 },
      }),
    )
    vi.stubGlobal('fetch', fetcher)
    try {
      const result = await new GovernedContentGenerationProvider({
        loadFrozenProvider: async () => frozenProvider(),
        decryptApiKey: () => 'test-key',
      }).generate(request(), {})

      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(result.metadata).toMatchObject({
        schemaValidated: false,
        candidateSyntaxRepairCount: candidate.repairs?.length ?? 0,
        candidateSyntaxRepairs: candidate.repairs && JSON.stringify(candidate.repairs),
        candidateType: candidate.type,
        candidateJsonSyntaxValid: candidate.syntaxValid,
        candidateTextLength: candidate.type === 'string' ? candidate.content.length : null,
        candidateTextHash:
          candidate.type === 'string' ? expect.stringMatching(/^[a-f0-9]{64}$/u) : null,
      })
      expect(result.finishReason).toBe('stop')
      expect(JSON.stringify(result.metadata)).not.toContain('test-key')
      expect(JSON.stringify(result.metadata)).not.toContain('unfinished')
      expect(JSON.stringify(result.metadata)).not.toContain('invalid"')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([
    { thinking: undefined, effort: undefined },
    { thinking: 'disabled' as const, effort: 'none' },
    { thinking: 'low' as const, effort: 'low' },
    { thinking: 'high' as const, effort: 'high' },
  ])(
    'sends the frozen thinking level in each OpenAI protocol ($thinking)',
    async ({ thinking, effort }) => {
      const invoke = async (protocol: 'openai-compatible' | 'openai-responses', body: unknown) => {
        const fetcher = vi.fn<typeof fetch>(async () => Response.json(body))
        vi.stubGlobal('fetch', fetcher)
        const frozen = frozenProvider()
        const result = await new GovernedContentGenerationProvider({
          loadFrozenProvider: async () => ({
            ...frozen,
            provider: { ...frozen.provider, protocol },
          }),
          decryptApiKey: () => 'test-key',
        }).generate({ ...request(), protocol, ...(thinking ? { thinking } : {}) }, {})
        return { result, sent: JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)) }
      }
      const chatUsage = { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 }
      const chatBody = (usage: object) => ({
        id: 'chatcmpl-thinking',
        object: 'chat.completion',
        created: 0,
        model: 'deepseek/deepseek-flash',
        choices: [
          { index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' },
        ],
        usage,
      })
      try {
        const chat = await invoke('openai-compatible', chatBody(chatUsage))
        expect(chat.sent.reasoning_effort).toBe(effort)
        // The SDK turns a missing figure into 0; only a reported 0 may be recorded as one.
        expect(chat.result.usage.reasoningTokens).toBeNull()
        for (const reasoning_tokens of [0, 7]) {
          const reported = await invoke(
            'openai-compatible',
            chatBody({ ...chatUsage, completion_tokens_details: { reasoning_tokens } }),
          )
          expect(reported.result.usage.reasoningTokens).toBe(reasoning_tokens)
        }
        const responses = await invoke('openai-responses', {
          id: 'resp-thinking',
          object: 'response',
          created_at: 0,
          status: 'completed',
          model: 'relay/some-model',
          output: [
            {
              type: 'message',
              id: 'msg-1',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: '{}', annotations: [] }],
            },
          ],
          usage: {
            input_tokens: 12,
            output_tokens: 9,
            total_tokens: 21,
            output_tokens_details: { reasoning_tokens: 5 },
          },
        })
        expect(responses.sent.reasoning?.effort).toBe(effort)
        expect(responses.sent.store).toBe(false)
        expect(responses.result.usage.reasoningTokens).toBe(5)
      } finally {
        vi.unstubAllGlobals()
      }
    },
  )

  it('normalizes timeout, rate limit and secret failures without leaking raw messages', () => {
    expect(
      normalizeContentProviderError(new Error('request timed out after secret=abc')),
    ).toMatchObject({
      category: 'timeout',
      retryable: true,
      message: 'Content generation Provider call timed out',
    })
    expect(
      normalizeContentProviderError({ statusCode: 429, message: 'raw provider body' }),
    ).toMatchObject({
      category: 'rate_limited',
      retryable: true,
      message: 'Content generation Provider is rate limited',
    })
    expect(normalizeContentProviderError(new Error('api-key-is-invalid-secret'))).toMatchObject({
      category: 'unknown',
      retryable: false,
      message: 'Content generation Provider call failed',
    })
  })

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])(
    'marks a request that never reached the Provider as unreachable (%s)',
    (code) => {
      const cause = Object.assign(new Error(`connect ${code} 10.0.0.1:443`), { code })
      const error = new APICallError({
        message: `Cannot connect to API: connect ${code}`,
        url: 'https://relay.example.test/v1/chat/completions',
        requestBodyValues: {},
        cause: Object.assign(new TypeError('fetch failed'), { cause }),
      })

      expect(isProviderUnreachableError(error)).toBe(true)
      const normalized = normalizeContentProviderError(error)
      expect(normalized).toMatchObject({
        category: 'unavailable',
        retryable: true,
        unreachable: true,
        message: 'Content generation Provider cannot be reached',
      })
      expect(normalized.message).not.toContain('10.0.0.1')
    },
  )

  it('keeps a Provider that answered with an outage or reset the connection as reached', () => {
    const outage = new APICallError({
      message: 'Service Unavailable',
      url: 'https://relay.example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 503,
      isRetryable: true,
    })
    expect(normalizeContentProviderError(outage)).toMatchObject({
      category: 'unavailable',
      unreachable: false,
    })
    const reset = new APICallError({
      message: 'Cannot connect to API: socket hang up',
      url: 'https://relay.example.test/v1/chat/completions',
      requestBodyValues: {},
      cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    })
    expect(isProviderUnreachableError(reset)).toBe(false)
    expect(normalizeContentProviderError(reset).unreachable).toBe(false)
  })

  it.each([true, false])(
    'recovers only public text omitted by the Anthropic SDK (text=%s)',
    async (hasPublicText) => {
      const candidate = { schemaVersion: 'generated-content.v1' }
      const fetcher = vi.fn<typeof fetch>(async () =>
        Response.json({
          id: 'message-proxy-response',
          type: 'message',
          role: 'assistant',
          model: 'gemini-3.8-flash',
          content: [
            { type: 'thinking', thinking: 'private-reasoning-must-not-be-used', signature: 'test' },
            ...(hasPublicText ? [{ type: 'text', text: JSON.stringify(candidate) }] : []),
          ],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 120, output_tokens: 240 },
        }),
      )
      vi.stubGlobal('fetch', fetcher)
      try {
        const resolved = frozenProvider()
        const result = await new GovernedContentGenerationProvider({
          loadFrozenProvider: async () => ({
            ...resolved,
            provider: { ...resolved.provider, protocol: 'anthropic' },
            model: { ...resolved.model, supplierModelId: 'gemini-3.8-flash-high' },
          }),
          decryptApiKey: () => 'test-key',
        }).generate({ ...request(), protocol: 'anthropic', model: 'gemini-3.8-flash-high' }, {})
        expect(fetcher).toHaveBeenCalledTimes(1)
        expect(fetcher.mock.calls[0]?.[0]).toBe('https://provider.example/v1/messages')
        const sent = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))
        expect(sent).toMatchObject({
          model: 'gemini-3.8-flash-high',
          tool_choice: { type: 'any' },
          tools: expect.arrayContaining([expect.objectContaining({ name: 'json' })]),
        })
        expect(result.value).toEqual(hasPublicText ? candidate : '')
        expect(result.metadata.schemaValidated).toBe(false)
        expect(result.model).toBe('gemini-3.8-flash')
        expect(JSON.stringify(result)).not.toContain('private-reasoning')
        expect(JSON.stringify(result)).not.toContain('test-key')
      } finally {
        vi.unstubAllGlobals()
      }
    },
  )

  it('returns unknown cost when the price or required cache category is unavailable', () => {
    const resolved = frozenProvider()
    expect(
      estimateContentProviderCostMicros({
        usage: {
          inputTokens: 1_000,
          outputTokens: 500,
          cacheReadTokens: null,
          cacheWriteTokens: null,
        },
        model: {
          ...resolved.model,
          capabilities: { ...resolved.model.capabilities, cacheReadTokens: true },
        },
        price: resolved.price,
      }),
    ).toBeNull()
    expect(
      estimateContentProviderCostMicros({
        usage: {
          inputTokens: 1_000,
          outputTokens: 500,
          cacheReadTokens: null,
          cacheWriteTokens: null,
        },
        model: resolved.model,
        price: null,
      }),
    ).toBeNull()
  })
})

describe('CLI Bridge generation transport', () => {
  const result = {
    text: '```json\n{"schemaVersion":"generated-content.v1"}\n```',
    usage: { inputTokens: 120, outputTokens: 8, cacheReadTokens: null },
    trace: {
      engine: 'codex',
      cliVersion: 'codex-cli 0.177.4',
      authMode: 'api-key',
      upstreamIdentity: 'example.test',
      promptWrappingVersion: null,
    },
  }

  function bridgeProvider(bridgeFetch: typeof fetch) {
    const frozen = frozenProvider()
    const invoker = vi.fn()
    const now = new Date()
    return {
      invoker,
      provider: new GovernedContentGenerationProvider({
        loadFrozenProvider: async () => {
          now.setTime(now.getTime() + 300)
          return {
            ...frozen,
            provider: {
              ...frozen.provider,
              protocol: 'cli-bridge',
              baseUrl: 'http://127.0.0.1:3103',
            },
          }
        },
        decryptApiKey: () => 'test-bridge-token',
        bridgeFetch,
        invokeStructuredContent: invoker,
        now: () => new Date(now),
      }),
    }
  }

  it('passes a thinking level and records the reasoning tokens a new Bridge returns', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ ...result, usage: { ...result.usage, reasoningTokens: 6 } }),
    )
    const answer = await bridgeProvider(fetcher).provider.generate(
      { ...request(), protocol: 'cli-bridge', thinking: 'high' },
      {},
    )
    const init = fetcher.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('contexta-bridge-version')).toBe('2')
    expect(JSON.parse(String(init?.body)).thinkingMode).toBe('high')
    expect(answer.usage.reasoningTokens).toBe(6)
  })

  it('names the cause when a Bridge cannot use the thinking level', async () => {
    const generate = (thinking: 'high' | undefined, code: string, headers?: HeadersInit) =>
      bridgeProvider(async () =>
        Response.json({ code, message: 'refused' }, { status: 400, headers }),
      ).provider.generate(
        { ...request(), protocol: 'cli-bridge', ...(thinking ? { thinking } : {}) },
        {},
      )
    const unsupported = {
      category: 'rejected',
      retryable: false,
      message: expect.stringContaining('thinking level'),
    }
    const current = { 'contexta-bridge-version': '2' }
    await expect(generate('high', 'INVALID_REQUEST')).rejects.toMatchObject(unsupported)
    await expect(generate('high', 'UNSUPPORTED_THINKING_LEVEL', current)).rejects.toMatchObject(
      unsupported,
    )
    // A current Bridge passing on the supplier's own refusal is not a version problem.
    for (const refused of [
      generate('high', 'INVALID_REQUEST', current),
      generate(undefined, 'INVALID_REQUEST'),
    ])
      await expect(refused).rejects.toMatchObject({
        category: 'rejected',
        message: 'CLI Bridge rejected the request or credentials',
      })
  })

  it('routes a frozen repair with its thinking mode, deadline, response and usage', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result))
    const { provider, invoker } = bridgeProvider(fetcher)
    const generated = await provider.generate(
      { ...request(), protocol: 'cli-bridge', operation: 'content_repair', thinking: 'disabled' },
      {},
    )
    expect(invoker).not.toHaveBeenCalled()
    expect(fetcher).toHaveBeenCalledOnce()
    const [endpoint, init] = fetcher.mock.calls[0] ?? []
    expect(endpoint).toBe('http://127.0.0.1:3103/v1/generate')
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer test-bridge-token' },
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      prompt: request().prompt.content,
      system: expect.stringContaining('Code-owned policy.'),
      model: request().model,
      thinkingMode: 'disabled',
      timeoutMs: request().timeoutMs - 300,
    })
    expect(generated).toMatchObject({
      value: { schemaVersion: 'generated-content.v1' },
      responseText: result.text,
      usage: result.usage,
      supplierRequestId: null,
      firstContentMs: null,
      metadata: result.trace,
    })
  })

  it.each([
    [503, 'CLI_UNAVAILABLE', 'unavailable', true],
    [429, 'UPSTREAM_RATE_LIMITED', 'rate_limited', true],
    [403, 'UPSTREAM_AUTH_FAILED', 'rejected', false],
    [400, 'UNKNOWN_MODEL', 'rejected', false],
    [504, 'TIMEOUT', 'timeout', true],
  ])('maps Bridge HTTP %s and %s to %s', async (status, code, category, retryable) => {
    const { provider } = bridgeProvider(async () =>
      Response.json({ code, message: 'private details' }, { status }),
    )
    await expect(
      provider.generate({ ...request(), protocol: 'cli-bridge' }, {}),
    ).rejects.toMatchObject({ category, retryable })
  })

  it('rejects malformed success responses and distinguishes a broken connection', async () => {
    expect(
      cliBridgeGenerateResponseSchema.safeParse({
        ...result,
        usage: { ...result.usage, inputTokens: -1 },
      }).success,
    ).toBe(false)
    const invalid = bridgeProvider(async () => Response.json({ text: 'missing trace and usage' }))
    await expect(
      invalid.provider.generate({ ...request(), protocol: 'cli-bridge' }, {}),
    ).rejects.toMatchObject({ category: 'invalid_response' })
    const broken = bridgeProvider(async () => {
      throw new TypeError('socket closed')
    })
    await expect(
      broken.provider.generate({ ...request(), protocol: 'cli-bridge' }, {}),
    ).rejects.toMatchObject({ category: 'unavailable', unreachable: false })
    const down = bridgeProvider(async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      })
    })
    await expect(
      down.provider.generate({ ...request(), protocol: 'cli-bridge' }, {}),
    ).rejects.toMatchObject({ category: 'unavailable', unreachable: true })
  })
})
