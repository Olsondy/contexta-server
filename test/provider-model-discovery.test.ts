import { beforeAll, describe, expect, it, vi } from 'vitest'

process.env.DATABASE_URL ??= 'postgresql://contexta:contexta@127.0.0.1:5432/contexta'
process.env.BETTER_AUTH_SECRET ??= 'provider-model-discovery-test-secret-32-chars'

let discoverProviderModels: typeof import('@/modules/content/generation/governance-service').discoverProviderModels
let checkProviderProtocols: typeof import('@/modules/content/generation/governance-service').checkProviderProtocols
let testProviderModels: typeof import('@/modules/content/generation/governance-service').testProviderModels

const actor = {
  adminUserId: 'admin-model-discovery',
  role: 'admin' as const,
  requestId: 'req-model-discovery',
}

beforeAll(async () => {
  ;({ checkProviderProtocols, discoverProviderModels, testProviderModels } = await import(
    '@/modules/content/generation/governance-service'
  ))
})

describe('provider model discovery', () => {
  it('loads and deduplicates OpenAI-compatible model IDs', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        object: 'list',
        data: [
          { id: 'gpt-model-a', object: 'model' },
          { id: 'gpt-model-a', object: 'model' },
          { id: 'gpt-model-b', object: 'model' },
        ],
      }),
    )

    await expect(
      discoverProviderModels(
        {
          source: 'connection',
          protocol: 'openai-compatible',
          baseUrl: 'https://provider.example/v1/',
          apiKey: 'server-only-key',
        },
        actor,
        { fetcher },
      ),
    ).resolves.toEqual({
      models: [
        { id: 'gpt-model-a', displayName: null, registered: false },
        { id: 'gpt-model-b', displayName: null, registered: false },
      ],
    })
    expect(fetcher).toHaveBeenCalledWith(
      'https://provider.example/v1/models',
      expect.objectContaining({
        method: 'GET',
        headers: { authorization: 'Bearer server-only-key' },
      }),
    )
  })

  it('uses OpenAI-compatible discovery for an Anthropic inference provider', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        object: 'list',
        data: [{ id: 'gemini-model-a', object: 'model' }],
      }),
    )

    await expect(
      discoverProviderModels(
        {
          source: 'connection',
          protocol: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          apiKey: 'anthropic-server-key',
        },
        actor,
        { fetcher },
      ),
    ).resolves.toEqual({
      models: [{ id: 'gemini-model-a', displayName: null, registered: false }],
    })
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/models',
      expect.objectContaining({
        headers: { authorization: 'Bearer anthropic-server-key' },
      }),
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('falls back to the native Anthropic catalog when compatible discovery fails', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({
          data: [{ id: 'claude-model-a', display_name: 'Claude Model A', type: 'model' }],
          has_more: false,
        }),
      )

    await expect(
      discoverProviderModels(
        {
          source: 'connection',
          protocol: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          apiKey: 'anthropic-server-key',
        },
        actor,
        { fetcher },
      ),
    ).resolves.toEqual({
      models: [{ id: 'claude-model-a', displayName: 'Claude Model A', registered: false }],
    })
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      'https://api.anthropic.com/v1/models?limit=1000',
      expect.objectContaining({
        headers: {
          'x-api-key': 'anthropic-server-key',
          'anthropic-version': '2023-06-01',
        },
      }),
    )
  })

  it('adds the OpenAI-compatible version segment for a provider root URL', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ data: [{ id: 'provider-model-a' }] }),
    )

    await discoverProviderModels(
      {
        source: 'connection',
        protocol: 'openai-compatible',
        baseUrl: 'https://provider.example',
        apiKey: 'server-only-key',
      },
      actor,
      { fetcher },
    )

    expect(fetcher).toHaveBeenCalledWith(
      'https://provider.example/v1/models',
      expect.objectContaining({ headers: { authorization: 'Bearer server-only-key' } }),
    )
  })

  it('turns unsupported list endpoints into a manual-entry recovery path', async () => {
    await expect(
      discoverProviderModels(
        {
          source: 'connection',
          protocol: 'openai-compatible',
          baseUrl: 'https://provider.example/v1',
          apiKey: 'server-only-key',
        },
        actor,
        {
          fetcher: vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })),
        },
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: '该模型供应商不支持自动获取模型列表，请手动填写模型 ID',
    })
  })
})

describe('provider model test', () => {
  const chatAnswer = {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1,
    model: 'model-ok',
    choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  }

  it('calls each HTTP model once and says why a model fails', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const model = JSON.parse(String(init?.body)).model
      if (model === 'model-ok') return Response.json(chatAnswer)
      if (model === 'model-client-only')
        return Response.json(
          { error: { message: 'This account only allows Codex official clients' } },
          { status: 403 },
        )
      return Response.json({ error: { message: 'model not found' } }, { status: 404 })
    })

    const { results } = await testProviderModels(
      {
        connection: {
          source: 'connection',
          protocol: 'openai-compatible',
          baseUrl: 'https://provider.example/v1',
          apiKey: 'server-only-key',
        },
        supplierModelIds: ['model-ok', 'model-client-only', 'model-missing'],
      },
      actor,
      { fetcher },
    )

    expect(
      results.map(({ supplierModelId, status, message }) => [supplierModelId, status, message]),
    ).toEqual([
      ['model-ok', 'passed', null],
      ['model-client-only', 'failed', '该服务仅限官方客户端，请选择订阅接入'],
      ['model-missing', 'failed', '供应商没有这个模型'],
    ])
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('sends one Bridge generate call per model, one after another', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      expect(url).toBe('http://127.0.0.1:3104/v1/generate')
      const model = JSON.parse(String(init?.body)).model
      if (model === 'bridge-down')
        return Response.json({ code: 'CLI_UNAVAILABLE', message: 'down' }, { status: 503 })
      return Response.json({
        text: 'OK',
        usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: null },
        trace: {
          engine: 'agy',
          cliVersion: '1.5.31',
          authMode: 'cli-login',
          upstreamIdentity: 'gemini-pro',
          promptWrappingVersion: 'cli-prompt-wrap.agy.v1',
        },
      })
    })

    const { results } = await testProviderModels(
      {
        connection: {
          source: 'connection',
          protocol: 'cli-bridge',
          baseUrl: 'http://127.0.0.1:3104',
          apiKey: 'bridge-token',
          subscriptionVendor: 'agy',
        },
        supplierModelIds: ['bridge-ok', 'bridge-down'],
      },
      actor,
      { fetcher },
    )

    expect(results.map(({ status, message }) => [status, message])).toEqual([
      ['passed', null],
      ['failed', '订阅服务暂时不可用'],
    ])
    expect(maxInFlight).toBe(1)
  })
})

describe('provider protocol check', () => {
  it('tries every API protocol with each model and reports which ones answer', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      const target = String(url)
      if (target.endsWith('/chat/completions'))
        return Response.json({
          id: 'chatcmpl-1',
          object: 'chat.completion',
          created: 1,
          model: 'model-a',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
        })
      if (target.endsWith('/responses'))
        return Response.json(
          { error: { message: 'This account only allows Codex official clients' } },
          { status: 403 },
        )
      return new Response('not found', { status: 404 })
    })

    const { results } = await checkProviderProtocols(
      {
        baseUrl: 'https://relay.example/v1',
        apiKey: 'server-only-key',
        supplierModelIds: ['model-a', 'model-b'],
      },
      actor,
      { fetcher },
    )

    expect(
      results.map(({ supplierModelId, protocol, status }) => [supplierModelId, protocol, status]),
    ).toEqual([
      ['model-a', 'openai-compatible', 'passed'],
      ['model-a', 'openai-responses', 'failed'],
      ['model-a', 'anthropic', 'failed'],
      ['model-b', 'openai-compatible', 'passed'],
      ['model-b', 'openai-responses', 'failed'],
      ['model-b', 'anthropic', 'failed'],
    ])
    expect(results[1]?.message).toBe('该服务仅限官方客户端，请选择订阅接入')
  })

  it('asks for a model when none is given and the provider lists none', async () => {
    await expect(
      checkProviderProtocols(
        { baseUrl: 'https://relay.example/v1', apiKey: 'server-only-key', supplierModelIds: [] },
        actor,
        { fetcher: vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })) },
      ),
    ).rejects.toMatchObject({ message: '请先选择模型，或填写一个模型后点「检测协议」' })
  })
})
