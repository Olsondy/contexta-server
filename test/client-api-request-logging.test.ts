import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { logger } from '@/lib/logger'
import { describeClientApiError } from '@/modules/client-api/error-diagnostics'
import { clientApiErrorResponse, clientApiOk } from '@/modules/client-api/http'
import {
  type ClientLearningRuntime,
  handleAppendTrainingEvent,
} from '@/modules/client-api/learning-handlers'
import { withClientApiLogging } from '@/modules/client-api/request-logging'
import { createLearningFactsService } from '@/modules/learning-facts/service'

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const sessionId = randomUUID()
const eventUrl = `http://127.0.0.1:3100/api/v1/training-sessions/${sessionId}/events`

describe('Client API request logging', () => {
  it('logs request/response metadata with the response requestId and leaves success bodies readable', async () => {
    const handler = withClientApiLogging(() =>
      clientApiOk(z.object({ value: z.string(), requestId: z.string() }), {
        value: 'private-success-data',
      }),
    )
    const response = await handler(
      new Request('http://localhost/api/v1/me?code=secret-code&state=secret-state', {
        headers: { authorization: 'Bearer secret-token', cookie: 'session=secret-cookie' },
      }),
    )
    const body = await response.json()
    const entry = vi.mocked(logger.info).mock.lastCall?.[0]
    expect(entry).toMatchObject({
      event: 'client_api_request',
      requestId: body.requestId,
      request: { method: 'GET', path: '/api/v1/me', queryKeys: ['code', 'state'] },
      response: { status: 200 },
      durationMs: expect.any(Number),
    })
    expect(body.value).toBe('private-success-data')
    expect(response.headers.get('x-request-id')).toBe(body.requestId)
    expect(JSON.stringify(entry)).not.toMatch(
      /secret-code|secret-state|secret-token|secret-cookie|private-success-data/,
    )
  })

  it('shows the offending event field when the real learning service rejects a non-UUID clientEventId', async () => {
    const runtime = {
      learningFacts: createLearningFactsService({} as never),
      learnerIdentity: { authenticateAccessToken: async () => ({ account: { id: randomUUID() } }) },
    } as unknown as ClientLearningRuntime
    const handler = withClientApiLogging((request) =>
      handleAppendTrainingEvent(request, { sessionId }, runtime),
    )
    const questionId = randomUUID()
    const response = await handler(
      new Request(eventUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer private-token',
          'idempotency-key': 'event-logging-test',
        },
        body: JSON.stringify({
          clientEventId: 'timestamp-random',
          expectedSessionVersion: 1,
          questionId,
          type: 'answer',
          answer: { kind: 'singleChoice', selectedOptionId: randomUUID() },
        }),
      }),
    )
    const body = await response.json()
    expect(response.status).toBe(422)
    expect(vi.mocked(logger.warn).mock.lastCall?.[0]).toMatchObject({
      requestId: body.requestId,
      request: {
        body: { clientEventId: 'timestamp-random', questionId, answer: { kind: 'singleChoice' } },
      },
      response: {
        status: 422,
        body: { code: 'INVALID_REQUEST', details: { fields: ['clientEventId'] } },
      },
      error: { errorCode: 'INVALID_INPUT', fields: ['clientEventId'] },
    })
  })

  it('preserves response-schema diagnostics internally and returns only the stable 500 error', async () => {
    const handler = withClientApiLogging(() =>
      clientApiOk(z.object({ count: z.number() }), { count: 'private-invalid-value' }),
    )
    const response = await handler(new Request('http://localhost/api/v1/me/wordbooks'))
    const body = await response.json()
    expect(response.status).toBe(500)
    expect(body).toMatchObject({ code: 'INTERNAL_ERROR' })
    const entry = vi.mocked(logger.error).mock.lastCall?.[0]
    expect(entry).toMatchObject({
      requestId: body.requestId,
      error: {
        name: 'ClientApiContractViolationError',
        cause: {
          name: 'ZodError',
          issues: [{ path: 'count', code: 'invalid_type', expected: 'number' }],
        },
      },
    })
    expect(JSON.stringify(entry)).not.toContain('private-invalid-value')
    expect(JSON.stringify(body)).not.toMatch(/ZodError|count|issues|stack/)
  })

  it('logs database causes and call sites without SQL, parameters, details or connection credentials', async () => {
    const cause = Object.assign(new Error('column "missing_column" does not exist'), {
      code: '42703',
      table: 'learning_events',
      column: 'missing_column',
      detail: 'private-account-data',
      query: 'private-inner-query',
      parameters: ['private-parameter'],
    })
    const databaseError = Object.assign(
      new Error('Failed query: select private-query\nparams: private-query-params', { cause }),
      {
        query: 'private-query',
        params: ['private-query-params'],
      },
    )
    const handler = withClientApiLogging(() => {
      throw databaseError
    })
    const response = await handler(new Request('http://localhost/api/v1/me/learning-state'))
    expect(response.status).toBe(500)
    const entry = vi.mocked(logger.error).mock.lastCall?.[0]
    expect(entry).toMatchObject({
      error: {
        message: 'Database query failed (SQL and parameters omitted)',
        frames: expect.arrayContaining([
          expect.stringContaining('client-api-request-logging.test.ts'),
        ]),
        cause: { errorCode: '42703', table: 'learning_events', column: 'missing_column' },
      },
    })
    expect(JSON.stringify(entry)).not.toMatch(
      /private-query|private-inner-query|private-account-data|private-parameter/,
    )
  })

  it('never reads authentication bodies, and redacts credentials and contacts in exception messages', async () => {
    const handler = withClientApiLogging(() => {
      throw new Error(
        'Bearer private-bearer password=private-password https://provider.test?code=private-code postgres://example@localhost/db contact@example.com 13812345678',
      )
    })
    const response = await handler(
      new Request('http://localhost/api/v1/auth/wechat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: 'private-body-code',
          phone: 'private-phone',
          password: 'private-body-password',
        }),
      }),
    )
    expect(response.status).toBe(500)
    expect(JSON.stringify(vi.mocked(logger.error).mock.lastCall?.[0])).not.toMatch(
      /private-|contact@example.com|13812345678/,
    )
  })

  it('bounds event previews without interfering with request consumption', async () => {
    let consumed = false
    const handler = withClientApiLogging(async (request) => {
      const body = await request.json()
      consumed = body.unknown.length > 8_192
      return clientApiErrorResponse(z.string().safeParse(1).error)
    })
    const response = await handler(
      new Request(eventUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unknown: 'private-large-input'.repeat(1_000) }),
      }),
    )
    expect(consumed).toBe(true)
    expect(response.status).toBe(422)
    expect(vi.mocked(logger.warn).mock.lastCall?.[0]).toMatchObject({
      request: { body: { omitted: 'previewTooLarge' } },
    })
    expect(JSON.stringify(vi.mocked(logger.warn).mock.lastCall?.[0])).not.toContain(
      'private-large-input',
    )
  })

  it('omits unrecognized event properties and validation input', async () => {
    const handler = withClientApiLogging(async (request) => {
      z.strictObject({ type: z.literal('answer') }).parse(await request.json())
      return new Response(null)
    })
    const response = await handler(
      new Request(eventUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'private-invalid-enum',
          password: 'private-event-password',
          answer: { token: 'private-answer-token' },
        }),
      }),
    )
    expect(response.status).toBe(422)
    const serialized = JSON.stringify(vi.mocked(logger.warn).mock.lastCall?.[0])
    expect(serialized).not.toMatch(/private-event-password|private-answer-token/)
    expect(
      describeClientApiError(z.enum(['answer']).safeParse('private-invalid-enum').error),
    ).not.toHaveProperty('input')
  })

  it('bounds circular cause chains and does not serialize arbitrary thrown objects', () => {
    const error = new Error('cycle')
    error.cause = error
    expect(describeClientApiError(error)).toMatchObject({ cause: { name: 'CauseChainTruncated' } })
    expect(describeClientApiError({ token: 'private-object-token' })).toEqual({
      name: 'NonErrorThrown',
      valueType: 'object',
    })
  })
})
