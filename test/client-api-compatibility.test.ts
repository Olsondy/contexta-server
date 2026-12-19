import { describe, expect, it } from 'vitest'
import { findBreakingOpenApiChanges } from '@/modules/client-api/openapi-compatibility'

function document(schema: Record<string, unknown>) {
  return {
    paths: {
      '/api/v1/example': {
        get: {
          responses: {
            200: { content: { 'application/json': { schema } } },
          },
        },
      },
    },
  }
}

describe('Client API compatibility checks', () => {
  it('rejects an open response identifier replacing a closed enum without claiming old values vanished', () => {
    const previous = document({ type: 'string', enum: ['firstWordCompletion', 'accountWelcome'] })
    const next = document({ type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,99}$' })
    expect(findBreakingOpenApiChanges(previous, next)).toEqual([
      'GET /api/v1/example response 200: response enum constraint removed',
    ])
  })
  it('rejects expanded response enums for closed consumers', () => {
    const previous = document({ type: 'string', enum: ['firstWordCompletion'] })
    const next = document({ type: 'string', enum: ['firstWordCompletion', 'accountWelcome'] })
    expect(findBreakingOpenApiChanges(previous, next)).toEqual([
      'GET /api/v1/example response 200: response enum value added: accountWelcome',
    ])
    const request = (schema: unknown) => ({
      paths: {
        '/api/v1/example': {
          post: {
            requestBody: { content: { 'application/json': { schema } } },
            responses: {},
          },
        },
      },
    })
    expect(
      findBreakingOpenApiChanges(
        request({ type: 'string', enum: ['answer'] }),
        request({ type: 'string', enum: ['answer', 'reveal'] }),
      ),
    ).toEqual([])
  })
  it('allows an added optional response field', () => {
    const previous = document({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    })
    const next = document({
      type: 'object',
      properties: { id: { type: 'string' }, label: { type: 'string' } },
      required: ['id'],
    })
    expect(findBreakingOpenApiChanges(previous, next)).toEqual([])
  })

  it('rejects removed fields, narrowed enums and changed constants', () => {
    const previous = document({
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['active', 'revoked'] },
        window: { type: 'string', const: '7d' },
      },
      required: ['id'],
    })
    const removed = document({
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active'] },
        window: { type: 'string', const: '30d' },
        extra: { type: 'string' },
      },
      required: ['status', 'extra'],
    })

    expect(findBreakingOpenApiChanges(previous, removed)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('id: property removed'),
        expect.stringContaining('enum value removed: revoked'),
        expect.stringContaining('const changed from 7d to 30d'),
      ]),
    )
  })

  it('allows a newly required response field while rejecting a newly required request field', () => {
    const responseBefore = document({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    })
    const responseAfter = document({
      type: 'object',
      properties: { id: { type: 'string' }, reward: { type: 'number' } },
      required: ['id', 'reward'],
    })
    expect(findBreakingOpenApiChanges(responseBefore, responseAfter)).toEqual([])
    const requestBefore = {
      paths: {
        '/api/v1/example': {
          post: {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { id: { type: 'string' } },
                    required: ['id'],
                  },
                },
              },
            },
            responses: {},
          },
        },
      },
    }
    const requestAfter = {
      paths: {
        '/api/v1/example': {
          post: {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { id: { type: 'string' }, reward: { type: 'number' } },
                    required: ['id', 'reward'],
                  },
                },
              },
            },
            responses: {},
          },
        },
      },
    }
    expect(findBreakingOpenApiChanges(requestBefore, requestAfter)).toContain(
      'POST /api/v1/example request.reward: newly required property',
    )
  })
})
