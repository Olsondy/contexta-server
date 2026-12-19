import { describe, expect, it } from 'vitest'
import {
  type AgentRuntimeAdapter,
  agentRuntimeEventSchema,
  aiSdkToolsForMode,
  allowedAgentTools,
  assertAllowedAgentProposalKind,
  assertAllowedAgentTool,
  createAgentUIStream,
  MockAgentRuntimeAdapter,
} from '@/modules/content/generation/agent-runtime'

async function readStream(stream: ReadableStream) {
  const chunks = []
  const reader = stream.getReader()
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) return chunks
    chunks.push(chunk.value)
  }
}

describe('Agent runtime boundary', () => {
  it('uses a mode-specific allowlist and rejects undeclared runtime tools', () => {
    expect(allowedAgentTools('content_operations')).toContain('create_scheme_proposal')
    expect(allowedAgentTools('content_operations')).not.toContain('execute_sql')
    expect(() => assertAllowedAgentTool('content_operations', 'execute_sql')).toThrow(
      'Agent tool is not allowed',
    )
    expect(
      agentRuntimeEventSchema.safeParse({
        type: 'activity',
        tool: 'execute_sql',
        status: 'completed',
        summary: 'must be rejected',
      }).success,
    ).toBe(false)
    expect(Object.keys(aiSdkToolsForMode('content_operations'))).toEqual(
      allowedAgentTools('content_operations'),
    )
    expect(() => assertAllowedAgentProposalKind('content_operations', 'execute_sql')).toThrow(
      'Agent proposal is not allowed',
    )
  })

  it('cannot construct a Mock runtime when production or Mock-disabled', () => {
    expect(
      () => new MockAgentRuntimeAdapter({ APP_ENV: 'production', CONTENT_GENERATION_MOCK: false }),
    ).toThrow('disabled')
    expect(
      () => new MockAgentRuntimeAdapter({ APP_ENV: 'staging', CONTENT_GENERATION_MOCK: false }),
    ).toThrow('disabled')
    expect(
      new MockAgentRuntimeAdapter({ APP_ENV: 'test', CONTENT_GENERATION_MOCK: true }).kind,
    ).toBe('mock')
  })

  it('adapts the controlled Mock protocol to an AI SDK UI stream', async () => {
    const stream = createAgentUIStream(
      new MockAgentRuntimeAdapter({ APP_ENV: 'test', CONTENT_GENERATION_MOCK: true }),
      {
        conversationId: '00000000-0000-4000-8000-000000000001',
        messageId: '00000000-0000-4000-8000-000000000002',
        mode: 'content_operations',
        text: 'Draft a scheme proposal.',
      },
    )
    const chunks = await readStream(stream)
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: 'data-activity',
        data: expect.objectContaining({ tool: 'get_scheme_context' }),
      }),
    )
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta' }))
  })

  it('publishes validated text stages in order and persists only the successful presentation', async () => {
    const completed: Array<{ text: string; artifactKind?: string; intervention?: string }> = []
    const adapter: AgentRuntimeAdapter = {
      kind: 'mock',
      async *stream() {
        yield { type: 'stage', stage: { phase: 'understanding' } }
        yield {
          type: 'stage',
          stage: { phase: 'composing', artifactKind: 'text', intervention: 'none' },
        }
        yield { type: 'text_delta', text: '公开回复' }
        yield {
          type: 'stage',
          stage: { phase: 'completed', artifactKind: 'text', intervention: 'none' },
        }
        yield { type: 'finish' }
      },
    }
    const chunks = await readStream(
      createAgentUIStream(
        adapter,
        {
          conversationId: '00000000-0000-4000-8000-000000000001',
          messageId: '00000000-0000-4000-8000-000000000002',
          mode: 'content_operations',
          text: '回答一个普通问题。',
        },
        undefined,
        {
          onTextComplete: async (text, presentation) => {
            completed.push({
              text,
              artifactKind: presentation?.artifactKind,
              intervention: presentation?.intervention,
            })
          },
        },
      ),
    )

    const publicOrder = chunks
      .filter((chunk) => chunk.type === 'data-stage' || chunk.type === 'text-delta')
      .map((chunk) => (chunk.type === 'data-stage' ? `stage:${chunk.data.phase}` : 'text-delta'))
    expect(publicOrder).toEqual([
      'stage:understanding',
      'stage:composing',
      'text-delta',
      'stage:completed',
    ])
    expect(completed).toEqual([{ text: '公开回复', artifactKind: 'text', intervention: 'none' }])
    expect(JSON.stringify(chunks)).not.toContain('reasoning')
    expect(JSON.stringify(chunks)).not.toContain('thinking')
  })

  it('streams a validated structured query artifact without exposing arbitrary fields', async () => {
    const adapter: AgentRuntimeAdapter = {
      kind: 'mock',
      async *stream() {
        yield {
          type: 'query_result',
          result: {
            schemaVersion: 'agent-query-result.v1',
            variant: 'metric_summary',
            title: '当前内容准备状态',
            summary: '查询完成。',
            sourceActivityCallIds: ['get_content_statistics:1'],
            scope: '当前授权范围',
            metrics: [{ key: 'words', label: '基础词条', value: 12 }],
          },
        }
        yield { type: 'text_delta', text: '查询完成。' }
        yield { type: 'finish' }
      },
    }
    const chunks = await readStream(
      createAgentUIStream(adapter, {
        conversationId: '00000000-0000-4000-8000-000000000001',
        messageId: '00000000-0000-4000-8000-000000000002',
        mode: 'content_operations',
        text: '查询内容统计。',
      }),
    )

    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: 'data-queryResult',
        data: expect.objectContaining({ variant: 'metric_summary' }),
      }),
    )
    expect(JSON.stringify(chunks)).not.toContain('thinking')
  })

  it('persists interruption through a public hook without treating it as completion', async () => {
    const controller = new AbortController()
    const interrupted: string[] = []
    const terminalStatuses: string[] = []
    const completed: string[] = []
    const adapter: AgentRuntimeAdapter = {
      kind: 'mock',
      async *stream() {
        yield { type: 'text_delta', text: 'partial public response' }
        controller.abort()
      },
    }
    await readStream(
      createAgentUIStream(
        adapter,
        {
          conversationId: '00000000-0000-4000-8000-000000000001',
          messageId: '00000000-0000-4000-8000-000000000002',
          mode: 'content_operations',
          text: 'Draft a scheme proposal.',
        },
        controller.signal,
        {
          onInterrupted: async (text, status) => {
            interrupted.push(text)
            terminalStatuses.push(status)
          },
          onTextComplete: async (text) => {
            completed.push(text)
          },
        },
      ),
    )
    expect(interrupted).toEqual(['partial public response'])
    expect(terminalStatuses).toEqual(['interrupted'])
    expect(completed).toEqual([])
  })

  it('publishes and persists an adapter failure without completing the Turn', async () => {
    const interrupted: string[] = []
    const terminalStatuses: string[] = []
    const completed: string[] = []
    const adapter: AgentRuntimeAdapter = {
      kind: 'mock',
      async *stream() {
        yield { type: 'text_delta', text: 'partial response before failure' }
        throw new Error('runtime failed')
      },
    }
    const chunks = await readStream(
      createAgentUIStream(
        adapter,
        {
          conversationId: '00000000-0000-4000-8000-000000000001',
          messageId: '00000000-0000-4000-8000-000000000002',
          mode: 'content_operations',
          text: 'Draft a scheme proposal.',
        },
        undefined,
        {
          onInterrupted: async (text, status) => {
            interrupted.push(text)
            terminalStatuses.push(status)
          },
          onTextComplete: async (text) => {
            completed.push(text)
          },
        },
      ),
    )
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'error' }))
    expect(chunks).toContainEqual({ type: 'data-stage', data: { phase: 'failed' } })
    expect(chunks).not.toContainEqual(
      expect.objectContaining({ type: 'data-stage', data: { phase: 'completed' } }),
    )
    expect(interrupted).toEqual(['partial response before failure'])
    expect(terminalStatuses).toEqual(['failed'])
    expect(completed).toEqual([])
  })
  it('drops late events from an adapter that ignores abort and waits for its cleanup', async () => {
    const controller = new AbortController()
    const activities: string[] = []
    const interrupted: string[] = []
    let cleanedUp = false
    const adapter: AgentRuntimeAdapter = {
      kind: 'mock',
      async *stream() {
        try {
          yield { type: 'text_delta', text: '保留的回复' }
          controller.abort()
          yield {
            type: 'activity',
            tool: 'get_scheme_context',
            status: 'completed',
            summary: '迟到事件',
          }
          yield { type: 'text_delta', text: '不应出现' }
          yield { type: 'finish' }
        } finally {
          await Promise.resolve()
          cleanedUp = true
        }
      },
    }
    const chunks = await readStream(
      createAgentUIStream(
        adapter,
        {
          conversationId: '00000000-0000-4000-8000-000000000001',
          messageId: '00000000-0000-4000-8000-000000000002',
          mode: 'content_operations',
          text: '继续',
        },
        controller.signal,
        {
          onActivity: async (event) => {
            activities.push(event.summary)
          },
          onInterrupted: async (text, status) => {
            expect(cleanedUp).toBe(true)
            interrupted.push(text)
            expect(status).toBe('interrupted')
          },
        },
      ),
    )
    expect(activities).toEqual([])
    expect(interrupted).toEqual(['保留的回复'])
    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false)
    expect(chunks).toContainEqual({ type: 'data-stage', data: { phase: 'interrupted' } })
    expect(chunks).not.toContainEqual(
      expect.objectContaining({ type: 'data-stage', data: { phase: 'completed' } }),
    )
    expect(JSON.stringify(chunks)).not.toContain('不应出现')
  })
})
