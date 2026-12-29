import { simulateReadableStream, streamText } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  AnthropicSchemeAgentProvider,
  OpenAiCompatibleSchemeAgentProvider,
  OpenAiResponsesSchemeAgentProvider,
  type SchemeAgentToolExecutor,
  type SchemeProviderInvocationObserver,
} from '@/modules/content/generation/scheme-chat-provider'

type ToolDefinition = {
  inputSchema: { safeParse(input: unknown): { success: boolean } }
  execute?: (input: unknown) => Promise<unknown>
}

type StreamOptions = {
  model: { provider: string; modelId: string }
  system?: string
  messages?: Array<{ role: string; content: string }>
  tools?: Record<string, ToolDefinition>
  abortSignal?: AbortSignal
  stopWhen?: unknown
  maxRetries?: number
  temperature?: number
  providerOptions?: { openai?: { store?: boolean } }
  onError?: (event: { error: unknown }) => void
  onStepStart?: (event: { callId: string; stepNumber: number; modelId: string }) => Promise<void>
}

function sdkResult({
  text,
  id = 'request-1',
  model = 'resolved-model',
  inputTokens = 20,
  outputTokens = 10,
}: {
  text: string
  id?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
}) {
  return {
    text: Promise.resolve(text),
    usage: Promise.resolve({ inputTokens, outputTokens }),
    steps: Promise.resolve([
      {
        response: { id, modelId: model },
        model: { provider: 'sdk-test-provider', modelId: model },
      },
    ]),
  }
}

function analysis(overrides: Record<string, unknown> = {}) {
  const facts = (overrides.facts as Record<string, unknown> | undefined) ?? {
    learningGoal: '帮助学习者在原创校园语境中理解词义',
    learningScenes: ['校园生活'],
  }
  const suggestions = (overrides.suggestions as Array<Record<string, unknown>> | undefined) ?? []
  return JSON.stringify({
    schemaVersion: 'agent-turn-output.v1',
    responseText: '已识别方案名称和原创语境方向。',
    factObservations: [
      ...Object.entries(facts).map(([factId, value]) => ({
        factId,
        kind: 'explicit',
        value,
        confidence: 1,
        sourceText: '用户本轮明确表达',
      })),
      ...suggestions.map((suggestion) => ({
        factId: suggestion.fieldId,
        kind: 'suggestion',
        value: suggestion.value,
        confidence: 0.8,
        sourceText: String(suggestion.reason ?? '模型建议'),
      })),
    ],
    unsupportedRequests: [],
    ...Object.fromEntries(
      Object.entries(overrides).filter(([key]) => !['facts', 'suggestions'].includes(key)),
    ),
  })
}

const allTools = [
  'get_content_standard',
  'list_content_capabilities',
  'get_scheme_context',
  'validate_scheme_draft',
  'create_scheme_proposal',
  'get_wordbook_summary',
  'get_content_statistics',
  'get_task_summary',
]

function providerInput(message: string, extra: Record<string, unknown> = {}) {
  const pendingClarification = extra.pendingClarification
  return {
    message,
    conversation: [],
    ...extra,
    compiledRequest: {
      schemaVersion: 'compiled-agent-turn.v1' as const,
      provenance: {
        configuration: {
          schemaVersion: 'agent-configuration-ref.v1' as const,
          configurationHash: 'a'.repeat(64),
          definition: {
            version: 'content-operations-definition.v1' as const,
            hash: 'f'.repeat(64),
          },
          copyVersions: [{ scope: 'agent', versionId: null, version: null, contentHash: null }],
          platformPolicy: { version: 'platform.v1', hash: 'b'.repeat(64) },
          domainPolicy: { version: 'domain.v1', hash: 'c'.repeat(64) },
        },
        promptVersionId: 'test-prompt-pack.v1',
        platformPolicy: { version: 'platform.v1', hash: 'b'.repeat(64) },
        domainPolicy: { version: 'domain.v1', hash: 'c'.repeat(64) },
      },
      system:
        'Configured Prompt Pack: suggestion values must be strings; exam scenes are not unsafe requests.',
      messages: [
        ...(pendingClarification
          ? [{ role: 'assistant' as const, content: JSON.stringify(pendingClarification) }]
          : []),
        { role: 'user' as const, content: message },
      ],
      allowedTools: allTools,
      repairPrompt: {
        template:
          '候选：{{candidate}}\n错误：{{errors}}\n只返回完整 JSON；suggestions[].value 必须是非空字符串。',
        variableAllowlist: ['candidate', 'errors'],
      },
      responseSchemaVersion: 'agent-turn-output.v1' as const,
      inputHash: 'd'.repeat(64),
      renderedPromptHash: 'e'.repeat(64),
    },
  }
}

function anthropicProvider(
  streamer: typeof streamText = streamTextMock as typeof streamText,
  observer?: SchemeProviderInvocationObserver,
) {
  return new AnthropicSchemeAgentProvider(
    {
      baseUrl: 'https://anthropic-proxy.example.test',
      apiKey: 'anthropic-server-secret',
      model: 'configured-model',
      providerName: 'test-anthropic-proxy',
      timeoutMs: 5_000,
      maxToolRounds: 3,
    },
    fetch,
    streamer,
    observer,
  )
}

const streamTextMock = vi.fn()

describe('AI SDK scheme Chat Agent Provider', () => {
  beforeEach(() => {
    streamTextMock.mockReset()
  })

  it('uses AI SDK Core with only strictly validated registered tools', async () => {
    streamTextMock.mockImplementation((rawOptions: unknown) => {
      const options = rawOptions as StreamOptions
      const execution = options.tools?.get_content_standard?.execute?.({})
      const result = sdkResult({ text: analysis(), id: 'request-1' })
      return {
        ...result,
        steps: Promise.resolve(execution).then(() => result.steps),
      }
    })
    const tools: SchemeAgentToolExecutor = {
      execute: vi.fn(async () => ({
        standard: {
          standardKey: 'short-training',
          titleZh: '短训练',
          descriptionZh: '一份完整的词义、双语阅读、十道练习和深入解析内容。',
        },
      })),
    }
    const onActivity = vi.fn()

    const result = await anthropicProvider().analyze(
      providerInput('做一个校园短训练'),
      tools,
      undefined,
      onActivity,
    )

    expect(tools.execute).toHaveBeenCalledWith('get_content_standard', {})
    expect(result.analysis.facts).toMatchObject({
      goal: '帮助学习者在原创校园语境中理解词义',
      scenes: ['校园生活'],
    })
    expect(result).toMatchObject({
      provider: 'test-anthropic-proxy',
      model: 'resolved-model',
      requestIds: ['request-1'],
      usage: { inputTokens: 20, outputTokens: 10, costMicros: null },
    })
    expect(onActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'get_content_standard:1',
        sequence: 1,
        tool: 'get_content_standard',
        status: 'started',
        summary: '核对内容要求',
        offsetMs: expect.any(Number),
      }),
    )
    expect(onActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'get_content_standard:1',
        sequence: 2,
        status: 'completed',
        summary: '核对内容要求',
        durationMs: expect.any(Number),
        result: expect.stringContaining('短训练'),
      }),
    )
    const options = streamTextMock.mock.calls[0]?.[0] as StreamOptions
    expect(Object.keys(options.tools ?? {})).toEqual([
      'get_content_standard',
      'list_content_capabilities',
      'get_scheme_context',
      'validate_scheme_draft',
      'create_scheme_proposal',
      'get_wordbook_summary',
      'get_content_statistics',
      'get_task_summary',
    ])
    expect(options.maxRetries).toBe(0)
    expect(options.temperature).toBeUndefined()
    expect(options.system).toContain('Configured Prompt Pack')
    expect(options.onError).toBeTypeOf('function')
    expect(options.tools?.get_content_standard?.inputSchema.safeParse({}).success).toBe(true)
    expect(
      options.tools?.get_content_standard?.inputSchema.safeParse({ extra: true }).success,
    ).toBe(false)
    expect(
      options.tools?.validate_scheme_draft?.inputSchema.safeParse({ facts: {}, extra: true })
        .success,
    ).toBe(false)
    expect(JSON.stringify(options)).not.toContain('anthropic-server-secret')
  })

  it('reads the declared query intent and shows the understanding and lookup as steps', async () => {
    streamTextMock.mockImplementation((rawOptions: unknown) => {
      const options = rawOptions as StreamOptions
      const execution = (async () => {
        await options.tools?.understand_request?.execute?.({
          summary: '想知道现在一共有几本词本',
          points: ['统计全部未归档词本'],
        })
        await options.tools?.list_wordbooks?.execute?.({})
      })()
      const result = sdkResult({
        text: JSON.stringify({
          schemaVersion: 'agent-turn-output.v1',
          intent: 'wordbook.inspect',
          responseText: '现在共有 2 本词本，其中 1 本已发布。',
          factObservations: [],
          unsupportedRequests: [],
        }),
      })
      return { ...result, steps: execution.then(() => result.steps) }
    })
    const execute = vi.fn(async (name: string, input: unknown) =>
      name === 'understand_request'
        ? (input as Record<string, unknown>)
        : {
            status: 'found',
            filters: { archived: 'active' },
            total: 2,
            published: 1,
            wordbooks: [
              { name: '雅思写作', category: '雅思', memberCount: 20, publishedVersion: 2 },
              { name: '日常口语', category: '日常英语', memberCount: 30, publishedVersion: null },
            ],
          },
    )
    const onActivity = vi.fn()

    const result = await anthropicProvider().analyze(
      {
        ...providerInput('现在有几个词本了?'),
        compiledRequest: {
          ...providerInput('现在有几个词本了?').compiledRequest,
          allowedTools: ['understand_request', 'list_wordbooks', ...allTools],
        },
      },
      { execute },
      undefined,
      onActivity,
    )

    expect(result.analysis.intent).toBe('wordbook_inspect')
    expect(onActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'understand_request',
        status: 'completed',
        summary: '理解要求',
        result: '想知道现在一共有几本词本',
        points: ['统计全部未归档词本'],
      }),
    )
    expect(onActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'list_wordbooks',
        status: 'completed',
        summary: '查询词本',
        result: '共 2 本，已发布 1 本',
        points: ['雅思写作 · 雅思 · 20 词 · 线上 v2', '日常口语 · 日常英语 · 30 词 · 未发布'],
      }),
    )
  })

  it('keeps an output without a declared intent on the generation path', async () => {
    streamTextMock.mockReturnValue(sdkResult({ text: analysis() }))
    const result = await anthropicProvider().analyze(providerInput('做一个校园短训练'), {
      execute: vi.fn(async () => ({})),
    })
    expect(result.analysis.intent).toBe('content_generate')
  })

  it('publishes a safe public result when a bounded tool fails', async () => {
    streamTextMock.mockImplementation((rawOptions: unknown) => {
      const options = rawOptions as StreamOptions
      const execution = options.tools?.get_content_standard?.execute?.({})
      const result = sdkResult({ text: analysis() })
      return {
        ...result,
        steps: Promise.resolve(execution).then(() => result.steps),
      }
    })
    const onActivity = vi.fn()

    await anthropicProvider().analyze(
      providerInput('做一个校园短训练'),
      {
        execute: vi.fn(async () => {
          throw new Error('internal database details must not be public')
        }),
      },
      undefined,
      onActivity,
    )

    expect(onActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'get_content_standard',
        status: 'failed',
        summary: '核对内容要求失败。',
        result: '暂时无法完成这一步，请稍后重试。',
      }),
    )
    expect(JSON.stringify(onActivity.mock.calls)).not.toContain('internal database details')
  })

  it('does not invoke AI SDK when the upstream request was already cancelled', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('Cancelled', 'AbortError'))
    const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

    await expect(
      anthropicProvider().analyze(providerInput('设计方案'), tools, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(streamTextMock).not.toHaveBeenCalled()
    expect(tools.execute).not.toHaveBeenCalled()
  })

  it('passes the same cancellation signal and bounded Tool Loop to AI SDK Core', async () => {
    streamTextMock.mockReturnValue(sdkResult({ text: analysis() }))
    const controller = new AbortController()
    const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

    await anthropicProvider().analyze(providerInput('设计方案'), tools, controller.signal)

    const options = streamTextMock.mock.calls[0]?.[0] as StreamOptions
    expect(options.abortSignal).toBe(controller.signal)
    expect(options.stopWhen).toBeDefined()
  })

  it('keeps pending-field help inside the bounded clarification schema', async () => {
    streamTextMock.mockReturnValue(
      sdkResult({
        text: analysis({
          facts: {},
          responseText: '训练目标描述学习者完成训练后能够做到什么。',
          suggestions: [
            {
              fieldId: 'goal',
              value: '学习者能够在原创语境中判断目标词含义并解释主要干扰项。',
              reason: '这是可观察的训练结果，不会改变固定题量。',
            },
          ],
        }),
      }),
    )
    const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

    const result = await anthropicProvider().analyze(
      providerInput('训练目标是什么意思？请给我一个建议。', {
        pendingClarification: {
          questionSetId: '00000000-0000-4000-8000-000000000091',
          knownFacts: { schemeName: '原创语境短训练' },
          questions: [
            {
              id: 'goal',
              label: '训练目标',
              prompt: '学习者完成一次训练后，具体能够做到什么？',
              suggestions: [],
            },
          ],
        },
      }),
      tools,
    )

    expect(result.analysis.facts).toEqual({})
    expect(result.analysis.suggestions).toEqual([
      expect.objectContaining({ fieldId: 'goal', value: expect.stringContaining('判断目标词') }),
    ])
    const options = streamTextMock.mock.calls[0]?.[0] as StreamOptions
    expect(options.messages?.[0]).toMatchObject({ role: 'assistant' })
    expect(options.messages?.[0]?.content).toContain('questionSetId')
    expect(options.messages?.[0]?.content).toContain('训练目标')
    expect(options.messages?.at(-1)?.content).toContain('请给我一个建议')
  })

  it('performs one bounded AI SDK repair and records its version and usage', async () => {
    streamTextMock
      .mockReturnValueOnce(
        sdkResult({
          text: analysis({ facts: { schemeName: '备考词汇方案', difficulty: 'IELTS' } }),
          id: 'invalid-analysis',
          inputTokens: 10,
          outputTokens: 6,
        }),
      )
      .mockReturnValueOnce(
        sdkResult({
          text: analysis({ facts: { schemeName: '备考词汇方案' } }),
          id: 'repaired-analysis',
          inputTokens: 14,
          outputTokens: 8,
        }),
      )
    const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

    const result = await anthropicProvider().analyze(
      providerInput('结合雅思词汇 Rubric 做一个方案'),
      tools,
    )

    expect(streamTextMock).toHaveBeenCalledTimes(2)
    expect(result.analysis.facts).toEqual({})
    expect(result.trace).toMatchObject({
      repairPromptVersion: 'test-prompt-pack.v1:interaction-repair',
      requestIds: ['invalid-analysis', 'repaired-analysis'],
      inputTokens: 24,
      outputTokens: 14,
    })
    const repairOptions = streamTextMock.mock.calls[1]?.[0] as {
      messages: Array<{ content: string }>
      tools?: unknown
    }
    expect(repairOptions.tools).toBeUndefined()
    expect(repairOptions.messages.at(-1)?.content).toContain('facts.difficulty')
    expect(repairOptions.messages.at(-1)?.content).toContain('suggestions[].value 必须是非空字符串')
    expect(repairOptions.messages).toHaveLength(1)
    expect(repairOptions.messages[0]?.content).not.toContain('结合雅思词汇 Rubric 做一个方案')
  })

  it('accepts a long quoted word list without a repair and keeps every word', async () => {
    const targetWords = Array.from({ length: 240 }, (_, index) => `vocabulary${index}`)
    const output = JSON.parse(analysis({ facts: { targetWords } }))
    output.factObservations[0].sourceText = targetWords.join(', ')
    expect(output.factObservations[0].sourceText.length).toBeGreaterThan(1_000)
    streamTextMock.mockReturnValueOnce(
      sdkResult({
        text: JSON.stringify(output),
        id: 'long-quote',
        inputTokens: 1,
        outputTokens: 1,
      }),
    )

    const result = await anthropicProvider().analyze(providerInput('使用指定单词'), {
      execute: vi.fn(async () => ({})),
    })

    expect(streamTextMock).toHaveBeenCalledTimes(1)
    expect(result.analysis.facts.targetWords).toEqual(targetWords)
  })

  it('opens and completes one stable Provider Call for every AI SDK tool-loop request', async () => {
    const lifecycle: string[] = []
    streamTextMock.mockImplementation((rawOptions: unknown) => {
      const options = rawOptions as StreamOptions
      const run = async () => {
        for (const stepNumber of [0, 1]) {
          await options.onStepStart?.({ callId: 'sdk-call', stepNumber, modelId: 'resolved-model' })
        }
      }
      const done = run()
      return {
        text: done.then(() => analysis()),
        usage: done.then(() => ({ inputTokens: 20, outputTokens: 10 })),
        steps: done.then(() =>
          [1, 0].map((stepNumber) => ({
            callId: 'sdk-call',
            stepNumber,
            response: { id: `supplier-${stepNumber + 1}`, modelId: 'resolved-model' },
            model: { provider: 'sdk-test-provider', modelId: 'resolved-model' },
            finishReason: stepNumber === 0 ? 'tool-calls' : 'stop',
            text: stepNumber === 0 ? '' : 'public result',
            content: [
              { type: 'reasoning', text: 'private reasoning must not be persisted' },
              { type: 'text', text: 'public result' },
            ],
            toolCalls: [],
            toolResults: [],
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
            },
            performance: { responseTimeMs: 12.4 + stepNumber },
          })),
        ),
      }
    })
    const observer: SchemeProviderInvocationObserver = {
      start: vi.fn(async () => ({ invocation: 'initial' })),
      requestStarted: vi.fn(async (_context, request) => {
        lifecycle.push(`start:${request.sdkCallId}`)
      }),
      requestCompleted: vi.fn(async (_context, request) => {
        lifecycle.push(`complete:${request.sdkCallId}`)
      }),
      complete: vi.fn(async () => ({
        providerCallIds: [
          '00000000-0000-4000-8000-000000000201',
          '00000000-0000-4000-8000-000000000202',
        ],
        costMicros: 30,
      })),
      fail: vi.fn(async () => {}),
    }

    const result = await anthropicProvider(streamTextMock as typeof streamText, observer).analyze(
      providerInput('设计方案'),
      { execute: vi.fn(async () => ({})) },
    )

    expect(lifecycle).toEqual([
      'start:sdk-call:0',
      'start:sdk-call:1',
      'complete:sdk-call:1',
      'complete:sdk-call:0',
    ])
    for (const stepNumber of [0, 1]) {
      expect(observer.requestCompleted).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          sdkCallId: `sdk-call:${stepNumber}`,
          supplierRequestId: `supplier-${stepNumber + 1}`,
        }),
      )
    }
    expect(result.trace.providerCallIds).toHaveLength(2)
    expect(observer.requestStarted).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        snapshot: expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({
              name: 'get_content_standard',
              inputSchema: expect.objectContaining({ type: 'object' }),
            }),
          ]),
        }),
      }),
    )
    expect(JSON.stringify(vi.mocked(observer.requestCompleted).mock.calls)).not.toContain(
      'private reasoning must not be persisted',
    )
  })

  it.each(['', analysis()])(
    'fails the trailing request when AI SDK swallows a later tool-loop error (text: %j)',
    async (text) => {
      const upstreamError = Object.assign(new Error('upstream unavailable'), { statusCode: 502 })
      const model = new MockLanguageModelV4({
        doStream: async () => {
          if (model.doStreamCalls.length > 1) throw upstreamError
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 'text-1' },
                { type: 'text-delta', id: 'text-1', delta: text },
                { type: 'text-end', id: 'text-1' },
                {
                  type: 'tool-call',
                  toolCallId: 'tool-1',
                  toolName: 'get_content_standard',
                  input: '{}',
                },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
                  usage: {
                    inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                    outputTokens: { total: 10, text: 10, reasoning: 0 },
                  },
                },
              ],
              initialDelayInMs: null,
              chunkDelayInMs: null,
            }),
          }
        },
      })
      const streamer = vi.fn<typeof streamText>((options) => streamText({ ...options, model }))
      const requests = new Map<string, 'running' | 'succeeded' | 'failed'>()
      const context = { providerCallIds: [] as string[] }
      const observer: SchemeProviderInvocationObserver = {
        start: vi.fn(async () => context),
        requestStarted: vi.fn(async (_context, request) => {
          context.providerCallIds.push(request.sdkCallId)
          requests.set(request.sdkCallId, 'running')
        }),
        requestCompleted: vi.fn(async (_context, request) => {
          requests.set(request.sdkCallId, 'succeeded')
        }),
        complete: vi.fn(async () => ({ providerCallIds: [], costMicros: null })),
        fail: vi.fn(async () => {
          const trailingCallId = context.providerCallIds.at(-1)
          if (trailingCallId) requests.set(trailingCallId, 'failed')
        }),
      }
      const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

      await expect(
        anthropicProvider(streamer as typeof streamText, observer).analyze(
          providerInput('设计方案'),
          tools,
        ),
      ).rejects.toBe(upstreamError)

      expect(streamer).toHaveBeenCalledTimes(1)
      expect(model.doStreamCalls).toHaveLength(2)
      expect(tools.execute).toHaveBeenCalledWith('get_content_standard', {})
      expect(observer.start).toHaveBeenCalledTimes(1)
      expect(observer.requestStarted).toHaveBeenCalledTimes(2)
      expect(observer.requestCompleted).toHaveBeenCalledTimes(1)
      expect(observer.requestCompleted).toHaveBeenCalledWith(
        context,
        expect.objectContaining({
          sdkCallId: context.providerCallIds[0],
          finishReason: 'tool-calls',
        }),
      )
      expect(observer.complete).not.toHaveBeenCalled()
      expect(observer.fail).toHaveBeenCalledExactlyOnceWith(context, upstreamError)
      expect(vi.mocked(observer.requestCompleted).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(observer.fail).mock.invocationCallOrder[0] ?? 0,
      )
      expect([...requests.values()]).toEqual(['succeeded', 'failed'])
    },
  )

  it.each([true, false])(
    'fails an incomplete repair request (onError reported: %s)',
    async (reportsError) => {
      const upstreamError = Object.assign(new Error('repair unavailable'), { statusCode: 502 })
      streamTextMock.mockReturnValueOnce(sdkResult({ text: 'invalid JSON' }))
      streamTextMock.mockImplementationOnce((options: StreamOptions) => {
        const run = async () => {
          await options.onStepStart?.({
            callId: 'repair-call',
            stepNumber: 0,
            modelId: 'resolved-model',
          })
          if (reportsError) options.onError?.({ error: upstreamError })
        }
        const done = run()
        return {
          text: done.then(() => analysis()),
          usage: done.then(() => ({ inputTokens: 0, outputTokens: 0 })),
          steps: done.then(() => []),
        }
      })
      const observer: SchemeProviderInvocationObserver = {
        start: vi.fn(async ({ kind }) => ({ kind })),
        requestStarted: vi.fn(async () => {}),
        requestCompleted: vi.fn(async () => {}),
        complete: vi.fn(async () => ({ providerCallIds: [], costMicros: null })),
        fail: vi.fn(async () => {}),
      }
      const result = anthropicProvider(streamTextMock as typeof streamText, observer).analyze(
        providerInput('设计方案'),
        { execute: vi.fn(async () => ({})) },
      )

      if (reportsError) {
        await expect(result).rejects.toBe(upstreamError)
      } else {
        await expect(result).rejects.toThrow(
          'Scheme Agent Provider request started but returned no result step',
        )
      }
      expect(streamTextMock).toHaveBeenCalledTimes(2)
      expect(observer.complete).toHaveBeenCalledTimes(1)
      expect(observer.requestCompleted).not.toHaveBeenCalled()
      expect(observer.fail).toHaveBeenCalledExactlyOnceWith(
        { kind: 'repair' },
        reportsError ? upstreamError : expect.any(Error),
      )
    },
  )

  it('links initial and repair requests to stable Provider Call identities without reusing Tool call IDs', async () => {
    const initialCallId = '00000000-0000-4000-8000-000000000101'
    const repairCallId = '00000000-0000-4000-8000-000000000102'
    streamTextMock
      .mockReturnValueOnce(
        sdkResult({ text: analysis({ facts: { difficulty: 'unsupported' } }), id: 'supplier-1' }),
      )
      .mockReturnValueOnce(sdkResult({ text: analysis({ facts: {} }), id: 'supplier-2' }))
    const observer: SchemeProviderInvocationObserver = {
      start: vi.fn(async (input) => input),
      requestStarted: vi.fn(async () => {}),
      requestCompleted: vi.fn(async () => {}),
      complete: vi.fn(async (context) => ({
        providerCallIds: context.kind === 'repair' ? [repairCallId] : [initialCallId],
        costMicros: context.kind === 'repair' ? 20 : 10,
      })),
      fail: vi.fn(async () => {}),
    }

    const result = await anthropicProvider(streamTextMock as typeof streamText, observer).analyze(
      providerInput('设计方案'),
      { execute: vi.fn(async () => ({})) },
    )

    expect(result.trace.providerCallIds).toEqual([initialCallId, repairCallId])
    expect(result.usage.costMicros).toBe(30)
    expect(observer.start).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ kind: 'repair', parentProviderCallIds: [initialCallId] }),
    )
    expect(result.trace.providerCallIds).not.toContain('get_scheme_context:1')
  })

  it('maps each configured protocol to the matching AI SDK wire adapter', async () => {
    streamTextMock.mockReturnValue(sdkResult({ text: analysis() }))
    const config = {
      baseUrl: 'https://provider.example.test/v1',
      apiKey: 'secret',
      model: 'model',
      providerName: 'test-provider',
      timeoutMs: 5_000,
      maxToolRounds: 3,
    }
    const tools: SchemeAgentToolExecutor = { execute: vi.fn(async () => ({})) }

    for (const provider of [
      new OpenAiCompatibleSchemeAgentProvider(config, fetch, streamTextMock as typeof streamText),
      new OpenAiResponsesSchemeAgentProvider(config, fetch, streamTextMock as typeof streamText),
      new AnthropicSchemeAgentProvider(config, fetch, streamTextMock as typeof streamText),
    ]) {
      await provider.analyze(providerInput('设计方案'), tools)
    }

    const [chatOptions, responsesOptions, anthropicOptions] = streamTextMock.mock.calls.map(
      ([options]) => options as StreamOptions,
    )
    expect([
      chatOptions?.model.provider,
      responsesOptions?.model.provider,
      anthropicOptions?.model.provider,
    ]).toEqual(['test-provider.chat', 'test-provider.responses', 'test-provider'])
    expect(chatOptions?.providerOptions).toBeUndefined()
    expect(responsesOptions?.providerOptions).toEqual({
      openai: { store: false },
    })
    expect(anthropicOptions?.providerOptions).toBeUndefined()
  })
})
