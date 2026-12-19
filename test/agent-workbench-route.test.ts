import { beforeEach, describe, expect, it, vi } from 'vitest'

type ObservedActivity = {
  callId?: string
  sequence?: number
  tool: 'get_scheme_context' | 'get_content_statistics'
  status: 'started' | 'completed'
  summary: string
  result?: string
  offsetMs?: number
  durationMs?: number
}

const objectiveId = '00000000-0000-4000-8000-000000000020'
const createdConversationId = '00000000-0000-4000-8000-000000000021'

process.env.DATABASE_URL ??= 'postgresql://contexta:contexta@127.0.0.1:5432/contexta'
process.env.BETTER_AUTH_SECRET ??= 'contexta-test-secret-at-least-32-characters'

const {
  appendAgentMessage,
  finishConversationTurnTrace,
  beginConversationObjective,
  createSchemeAgentConversation,
  createSelectedSchemeAgentProvider,
  prepareIntelligentSchemeAgentTurn,
  routeState,
} = vi.hoisted(() => ({
  appendAgentMessage: vi.fn(async () => ({ id: 'persisted-message-id' })),
  finishConversationTurnTrace: vi.fn(async () => {}),
  beginConversationObjective: vi.fn(async () => ({ id: objectiveId })),
  createSchemeAgentConversation: vi.fn(async () => ({ id: createdConversationId })),
  createSelectedSchemeAgentProvider: vi.fn(async () => ({
    provider: { kind: 'mock' as 'mock' | 'provider' },
    modelSelection: {
      schemaVersion: 'scheme-turn-model-selection.v1' as const,
      environment: 'test' as const,
      providerVersionId: '00000000-0000-4000-8000-000000000010',
      modelVersionId: '00000000-0000-4000-8000-000000000011',
      promptPackVersionId: '00000000-0000-4000-8000-000000000012',
      provider: 'mock',
      model: 'mock-scheme-v1',
      protocol: 'mock' as 'openai-compatible' | 'openai-responses' | 'anthropic' | 'mock',
      temperatureBasisPoints: 2000,
      timeoutMs: 30_000,
      maxOutputTokens: 4096,
      maxRequests: 5,
    },
  })),
  prepareIntelligentSchemeAgentTurn: vi.fn(
    async (
      _input?: unknown,
      _actor?: unknown,
      _provider?: unknown,
      _signal?: AbortSignal,
      onActivity?: (activity: ObservedActivity) => Promise<void> | void,
      onObjective?: (objectiveId: string) => Promise<void> | void,
    ) => {
      await onObjective?.(objectiveId)
      await onActivity?.({
        callId: 'get_scheme_context:1',
        sequence: 1,
        tool: 'get_scheme_context',
        status: 'completed',
        summary: '已读取当前方案事实。',
        result: '当前方案：校园短训练（v1）；方案名称、训练目标、原创语境',
      })
      return {
        objectiveId,
        activitySummary: '已读取当前方案事实。',
        responseText: '已生成结构化澄清卡。',
        activities: [
          {
            tool: 'get_scheme_context',
            status: 'completed',
            summary: '已读取当前方案事实。',
          },
        ],
        trace: {
          schemaVersion: 'scheme-agent-turn-trace.v1',
          presentation: {
            schemaVersion: 'agent-turn-presentation.v1',
            artifactKind: 'clarification',
            intervention: 'input_required',
          },
          providerTrace: {
            schemaVersion: 'scheme-agent-trace.v1',
            provider: 'mock',
            model: 'deterministic-scheme-agent-v1',
            requestIds: [] as string[],
            systemPolicyVersion: 'scheme-agent-system-policy.v1',
            taskPromptVersion: 'scheme-agent-intent.v1',
            outputSchemaVersion: 'scheme-agent-analysis.v1',
            inputHash: 'a'.repeat(64),
            renderedPromptHash: 'b'.repeat(64),
            inputTokens: 0,
            outputTokens: 0,
            costMicros: 0 as number | null,
            latencyMs: 0,
          },
          outcome: {
            intent: 'content_generate',
            result: 'clarification',
            facts: {},
            missingFactIds: ['schemeName'],
            unsupportedRequests: [] as string[],
          },
          activities: [],
        },
      }
    },
  ),
  routeState: {
    session: {
      user: {
        id: 'admin-test-id',
        name: '内容管理员',
        email: 'admin@contexta.local',
        role: 'admin',
      },
      session: { id: 'session-test-id', expiresAt: new Date('2027-01-01T00:00:00.000Z') },
    } as null | {
      user: { id: string; name: string; email: string; role: 'admin' | 'publisher' | 'editor' }
      session: { id: string; expiresAt: Date }
    },
    environment: {
      APP_ENV: 'test',
      CONTENT_GENERATION_MOCK: true,
    },
  },
}))

vi.mock('@/modules/content/generation/conversation-trace', () => ({ finishConversationTurnTrace }))

vi.mock('@/modules/auth/service', () => ({
  getOptionalAdminSession: vi.fn(async () => routeState.session),
}))
vi.mock('@/config/env', () => ({ getServerEnvironment: () => routeState.environment }))

vi.mock('@/modules/content/generation/agent-facts', () => ({ appendAgentMessage }))
vi.mock('@/modules/agent/conversation-objective-service', () => ({ beginConversationObjective }))
vi.mock('@/modules/content/generation/governance-runtime', () => ({
  createSelectedSchemeAgentProvider,
}))
vi.mock('@/modules/content/generation/scheme-agent-service', () => ({
  createSchemeAgentConversation,
  prepareIntelligentSchemeAgentTurn,
}))

describe('scheme Agent stream Route', () => {
  it('chunks scheme-design assistant text for visible streaming in mock mode', async () => {
    const { publicTextChunks } = await import('@/modules/content/generation/scheme-text-chunks')
    expect(publicTextChunks('这是一个用于验证流式输出的中文回复内容。').length).toBeGreaterThan(1)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    createSelectedSchemeAgentProvider.mockResolvedValue({
      provider: { kind: 'mock' },
      modelSelection: {
        schemaVersion: 'scheme-turn-model-selection.v1',
        environment: 'test',
        providerVersionId: '00000000-0000-4000-8000-000000000010',
        modelVersionId: '00000000-0000-4000-8000-000000000011',
        promptPackVersionId: '00000000-0000-4000-8000-000000000012',
        provider: 'mock',
        model: 'mock-scheme-v1',
        protocol: 'mock',
        temperatureBasisPoints: 2000,
        timeoutMs: 30_000,
        maxOutputTokens: 4096,
        maxRequests: 5,
      },
    })
    routeState.session = {
      user: {
        id: 'admin-test-id',
        name: '内容管理员',
        email: 'admin@contexta.local',
        role: 'admin',
      },
      session: { id: 'session-test-id', expiresAt: new Date('2027-01-01T00:00:00.000Z') },
    }
    routeState.environment = {
      APP_ENV: 'test',
      CONTENT_GENERATION_MOCK: true,
    }
  })

  it('maps the transport envelope to the strict scheme turn input', async () => {
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const requestBody = {
      conversationId: '00000000-0000-4000-8000-000000000001',
      mode: 'content_operations',
      messageId: '00000000-0000-4000-8000-000000000002',
      idempotencyKey: '00000000-0000-4000-8000-000000000002',
      modelVersionId: '00000000-0000-4000-8000-000000000011',
      text: '设计一套日常原创语境深读方案。',
    }
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody),
      }),
    )

    const responseBody = await response.clone().text()
    expect(response.status, responseBody).toBe(200)
    expect(prepareIntelligentSchemeAgentTurn).toHaveBeenCalledWith(
      {
        conversationId: requestBody.conversationId,
        messageId: requestBody.messageId,
        idempotencyKey: requestBody.idempotencyKey,
        modelSelection: expect.objectContaining({ modelVersionId: requestBody.modelVersionId }),
        text: requestBody.text,
      },
      expect.objectContaining({ adminUserId: 'admin-test-id', role: 'admin' }),
      expect.objectContaining({ kind: 'mock' }),
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
    )
    await response.text()
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'activity', role: 'tool' }),
      expect.any(Object),
    )
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        structuredContent: expect.objectContaining({
          result: '当前方案：校园短训练（v1）；方案名称、训练目标、原创语境',
        }),
      }),
      expect.any(Object),
    )
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'text',
        role: 'assistant',
        structuredContent: expect.objectContaining({
          schemaVersion: 'scheme-agent-turn-trace.v1',
          presentation: {
            schemaVersion: 'agent-turn-presentation.v1',
            artifactKind: 'clarification',
            intervention: 'input_required',
          },
        }),
      }),
      expect.any(Object),
    )
  })

  it('creates and returns a Conversation only when a draft sends its first message', async () => {
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const requestBody = {
      mode: 'content_operations',
      messageId: '00000000-0000-4000-8000-000000000022',
      idempotencyKey: '00000000-0000-4000-8000-000000000022',
      modelVersionId: '00000000-0000-4000-8000-000000000011',
      text: '查询当前内容统计。',
    }
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requestBody),
      }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('x-contexta-conversation-id')).toBe(createdConversationId)
    expect(createSchemeAgentConversation).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ adminUserId: 'admin-test-id' }),
    )
    expect(beginConversationObjective).toHaveBeenCalledWith(
      createdConversationId,
      expect.any(Object),
    )
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: createdConversationId,
        objectiveId,
        idempotencyKey: requestBody.idempotencyKey,
        role: 'user',
        content: requestBody.text,
      }),
      expect.any(Object),
    )
    expect(prepareIntelligentSchemeAgentTurn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: createdConversationId }),
      expect.any(Object),
      expect.any(Object),
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
    )
    await response.text()
  })

  it('starts the protected stream before Provider preparation and chunks only the validated public response', async () => {
    routeState.environment = {
      APP_ENV: 'test',
      CONTENT_GENERATION_MOCK: true,
    }
    createSelectedSchemeAgentProvider.mockResolvedValueOnce({
      provider: { kind: 'provider' },
      modelSelection: {
        schemaVersion: 'scheme-turn-model-selection.v1',
        environment: 'test',
        providerVersionId: '00000000-0000-4000-8000-000000000010',
        modelVersionId: '00000000-0000-4000-8000-000000000011',
        promptPackVersionId: '00000000-0000-4000-8000-000000000012',
        provider: 'test-anthropic',
        model: 'test-model',
        protocol: 'anthropic',
        temperatureBasisPoints: 2000,
        timeoutMs: 30_000,
        maxOutputTokens: 4096,
        maxRequests: 5,
      },
    })
    prepareIntelligentSchemeAgentTurn.mockImplementationOnce(
      async (_input?, _actor?, _provider?, _signal?, onActivity?, onObjective?) => {
        await onObjective?.(objectiveId)
        await onActivity?.({
          callId: 'get_scheme_context:1',
          sequence: 1,
          tool: 'get_scheme_context',
          status: 'started',
          summary: '正在读取当前方案事实。',
          offsetMs: 4,
        })
        await onActivity?.({
          callId: 'get_scheme_context:1',
          sequence: 2,
          tool: 'get_scheme_context',
          status: 'completed',
          summary: '已读取当前方案事实。',
          result: '当前方案：校园短训练（v1）；方案名称、训练目标、原创语境',
          offsetMs: 8,
          durationMs: 4,
        })
        return {
          objectiveId,
          activitySummary: '已完成核对。',
          responseText: '这是经过业务校验后才允许公开并分段发送给运营人员的一段较长回复。',
          activities: [],
          trace: {
            schemaVersion: 'scheme-agent-turn-trace.v1',
            presentation: {
              schemaVersion: 'agent-turn-presentation.v1',
              artifactKind: 'clarification',
              intervention: 'input_required',
            },
            providerTrace: {
              schemaVersion: 'scheme-agent-trace.v1',
              provider: 'test-anthropic',
              model: 'test-model',
              requestIds: ['request-1'],
              systemPolicyVersion: 'scheme-agent-system-policy.v2',
              taskPromptVersion: 'scheme-agent-intent.v1',
              outputSchemaVersion: 'scheme-agent-analysis.v1',
              inputHash: 'a'.repeat(64),
              renderedPromptHash: 'b'.repeat(64),
              inputTokens: 10,
              outputTokens: 6,
              costMicros: null,
              latencyMs: 20,
            },
            outcome: {
              intent: 'content_generate',
              result: 'clarification',
              facts: {},
              missingFactIds: ['schemeName'],
              unsupportedRequests: [],
            },
            activities: [],
          },
        }
      },
    )
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: '00000000-0000-4000-8000-000000000001',
          mode: 'content_operations',
          messageId: '00000000-0000-4000-8000-000000000002',
          idempotencyKey: 'provider-stream',
          modelVersionId: '00000000-0000-4000-8000-000000000011',
          text: '设计一个原创语境方案',
        }),
      }),
    )

    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('当前方案：校园短训练（v1）；方案名称、训练目标、原创语境')
    expect(body).not.toContain('read_scheme_version')
    expect(body.indexOf('"phase":"understanding"')).toBeLessThan(body.indexOf('"phase":"acting"'))
    expect(body.indexOf('"phase":"acting"')).toBeLessThan(
      body.indexOf('当前方案：校园短训练（v1）'),
    )
    expect(body.indexOf('当前方案：校园短训练（v1）')).toBeLessThan(
      body.indexOf('"phase":"composing"'),
    )
    expect(body.indexOf('"phase":"composing"')).toBeLessThan(
      body.indexOf('这是经过业务校验后才允许公开'),
    )
    expect(body.indexOf('这是经过业务校验后才允许公开')).toBeLessThan(
      body.indexOf('"phase":"completed"'),
    )
    expect(body.match(/"type":"text-delta"/gu)?.length).toBeGreaterThan(1)
    expect(body).not.toContain('thinking')
    expect(body).not.toContain('server-secret')
  })

  it('streams and persists a Tool-backed structured query result', async () => {
    prepareIntelligentSchemeAgentTurn.mockImplementationOnce(
      async (_input?, _actor?, _provider?, _signal?, onActivity?, onObjective?) => {
        await onObjective?.(objectiveId)
        await onActivity?.({
          callId: 'get_content_statistics:1',
          sequence: 1,
          tool: 'get_content_statistics',
          status: 'started',
          summary: '统计内容状态',
        })
        await onActivity?.({
          callId: 'get_content_statistics:1',
          sequence: 2,
          tool: 'get_content_statistics',
          status: 'completed',
          summary: '统计内容状态',
          result: '词条 1284；草稿 218；待审核 46；已审核 792',
        })
        return {
          objectiveId,
          activitySummary: '查询已经完成。',
          responseText:
            '当前共有 1284 个未归档基础词条；内容记录中，草稿 218、待审核 46、已审核 792。',
          activities: [],
          trace: {
            schemaVersion: 'scheme-agent-turn-trace.v1',
            presentation: {
              schemaVersion: 'agent-turn-presentation.v1',
              artifactKind: 'query_result',
              intervention: 'none',
            },
            queryResult: {
              schemaVersion: 'agent-query-result.v1',
              variant: 'metric_summary',
              title: '当前内容准备状态',
              summary:
                '当前共有 1284 个未归档基础词条；内容记录中，草稿 218、待审核 46、已审核 792。',
              sourceActivityCallIds: ['get_content_statistics:1'],
              scope: '当前环境全部未归档基础词条',
              metrics: [
                { key: 'words', label: '基础词条', value: 1284 },
                { key: 'draft', label: '内容草稿', value: 218 },
              ],
            },
            providerTrace: {
              schemaVersion: 'scheme-agent-trace.v1',
              provider: 'mock',
              model: 'deterministic-scheme-agent-v1',
              requestIds: [],
              systemPolicyVersion: 'scheme-agent-system-policy.v1',
              taskPromptVersion: 'scheme-agent-intent.v1',
              outputSchemaVersion: 'scheme-agent-analysis.v1',
              inputHash: 'a'.repeat(64),
              renderedPromptHash: 'b'.repeat(64),
              inputTokens: 0,
              outputTokens: 0,
              costMicros: 0,
              latencyMs: 0,
            },
            outcome: {
              intent: 'content_stats',
              result: 'response_only',
              facts: {},
              missingFactIds: [],
              unsupportedRequests: [],
            },
            activities: [],
          },
        }
      },
    )
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: '00000000-0000-4000-8000-000000000001',
          mode: 'content_operations',
          messageId: '00000000-0000-4000-8000-000000000002',
          idempotencyKey: 'structured-query',
          modelVersionId: '00000000-0000-4000-8000-000000000011',
          text: '查询内容统计',
        }),
      }),
    )

    const body = await response.text()
    expect(body).toContain('"phase":"acting"')
    expect(body).toContain('"phase":"composing","artifactKind":"query_result"')
    expect(body).toContain('"type":"data-queryResult"')
    expect(body).toContain('"variant":"metric_summary"')
    expect(body).toContain('"phase":"completed","artifactKind":"query_result"')
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'assistant',
        kind: 'text',
        structuredContent: expect.objectContaining({
          queryResult: expect.objectContaining({ variant: 'metric_summary' }),
          presentation: expect.objectContaining({ artifactKind: 'query_result' }),
        }),
      }),
      expect.any(Object),
    )
  })

  it('allows content operators but rejects unauthenticated and unavailable Provider requests', async () => {
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const body = {
      conversationId: '00000000-0000-4000-8000-000000000001',
      mode: 'content_operations',
      messageId: '00000000-0000-4000-8000-000000000002',
      idempotencyKey: 'route-boundary',
      modelVersionId: '00000000-0000-4000-8000-000000000011',
      text: '设计方案',
    }
    const request = () =>
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })

    routeState.session = null
    expect((await POST(request())).status).toBe(401)

    routeState.session = {
      user: {
        id: 'publisher-test-id',
        name: '发布人员',
        email: 'publisher@contexta.local',
        role: 'publisher',
      },
      session: { id: 'publisher-session', expiresAt: new Date('2027-01-01T00:00:00.000Z') },
    }
    expect((await POST(request())).status).toBe(200)
    prepareIntelligentSchemeAgentTurn.mockClear()

    routeState.session.user.role = 'admin'
    routeState.environment = {
      APP_ENV: 'staging',
      CONTENT_GENERATION_MOCK: true,
    }
    createSelectedSchemeAgentProvider.mockRejectedValueOnce(
      new Error('governed route is not ready'),
    )
    const disabled = await POST(request())
    expect(disabled.status).toBe(500)
    await expect(disabled.json()).resolves.toMatchObject({ code: 'AGENT_UNAVAILABLE' })
    expect(prepareIntelligentSchemeAgentTurn).not.toHaveBeenCalled()
  })

  it('returns a stable unavailable response when turn preparation fails', async () => {
    prepareIntelligentSchemeAgentTurn.mockImplementationOnce(
      async (_input, _actor, _provider, _signal, _onActivity, onObjective) => {
        await onObjective?.(objectiveId)
        throw new Error('provider failed')
      },
    )
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: '00000000-0000-4000-8000-000000000001',
          mode: 'content_operations',
          messageId: '00000000-0000-4000-8000-000000000002',
          idempotencyKey: 'failed-turn',
          modelVersionId: '00000000-0000-4000-8000-000000000011',
          text: '设计方案',
        }),
      }),
    )
    expect(response.status).toBe(200)
    const responseText = await response.text()
    expect(responseText).toContain('本轮处理未完成')
    expect(responseText).toContain('"phase":"failed"')
    expect(responseText).not.toContain('"phase":"completed"')
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'assistant',
        status: 'interrupted',
        content: '本轮处理未完成，请稍后重试。',
      }),
      expect.anything(),
    )
    expect(finishConversationTurnTrace).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed' }),
    )
  })
  it('finishes interrupted persistence only after pending preparation has settled', async () => {
    const controller = new AbortController()
    let releasePreparation: (() => void) | undefined
    const held = new Promise<void>((resolve) => {
      releasePreparation = resolve
    })
    prepareIntelligentSchemeAgentTurn.mockImplementationOnce(
      async (_input, _actor, _provider, _signal, onActivity, onObjective) => {
        await onObjective?.(objectiveId)
        await onActivity?.({ tool: 'get_scheme_context', status: 'started', summary: '读取中' })
        await held
        controller.signal.throwIfAborted()
        throw new Error('Expected cancellation')
      },
    )
    const { POST } = await import('@/app/dashboard/(protected)/content-plans/stream/route')
    const response = await POST(
      new Request('http://localhost/dashboard/content-plans/stream', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'content_operations',
          messageId: '00000000-0000-4000-8000-000000000099',
          idempotencyKey: '00000000-0000-4000-8000-000000000099',
          modelVersionId: '00000000-0000-4000-8000-000000000011',
          text: '设计方案',
        }),
      }),
    )
    expect(response.headers.get('x-contexta-conversation-id')).toBe(createdConversationId)
    const body = response.text()
    controller.abort()
    await Promise.resolve()
    expect(finishConversationTurnTrace).not.toHaveBeenCalled()
    releasePreparation?.()
    await body
    expect(appendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'assistant',
        status: 'interrupted',
        conversationId: createdConversationId,
      }),
      expect.anything(),
    )
    expect(finishConversationTurnTrace).toHaveBeenCalledTimes(1)
    expect(finishConversationTurnTrace).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'interrupted' }),
    )
  })
})
