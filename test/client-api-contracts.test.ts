import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clientApiAuthenticationModes,
  clientApiContractRegistry,
} from '@/modules/client-api/contract-registry'
import { apiErrorSchema, clientApiVersion } from '@/modules/client-api/contracts/common'
import { shareChallengeAnswerResponseV1Schema } from '@/modules/client-api/contracts/share-challenges'
import { generateClientApiFixtureDocument } from '@/modules/client-api/fixtures'
import {
  generateClientOpenApiDocument,
  serializeClientOpenApiDocument,
  zodToOpenApiSchema,
} from '@/modules/client-api/openapi'

const expectedEndpoints = [
  'GET /api/v1/store/products',
  'POST /api/v1/store/orders',
  'GET /api/v1/store/orders/{orderId}',
  'GET /api/v1/buddies/{buddyId}/forms/{formId}/asset-bundle',
  'POST /api/v1/auth/wechat/login',
  'POST /api/v1/auth/qq/transactions',
  'GET /api/v1/auth/qq/callback',
  'POST /api/v1/auth/qq/handoffs/exchange',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/logout',
  'GET /api/v1/me',
  'GET /api/v1/legal/user-agreement',
  'PUT /api/v1/me/user-agreement-acceptance',
  'PATCH /api/v1/me/profile',
  'POST /api/v1/me/avatar',
  'GET /api/v1/learner-avatars/{avatarId}',
  'PUT /api/v1/me/phone/wechat',
  'POST /api/v1/me/closure-requests',
  'POST /api/v1/me/closure-requests/{closureRequestId}/cancel',
  'GET /api/v1/wordbooks',
  'GET /api/v1/wordbooks/{wordbookId}',
  'GET /api/v1/wordbooks/{wordbookId}/active-release/items',
  'GET /api/v1/release-items/{releaseItemId}',
  'GET /api/v1/release-items/{releaseItemId}/card-reading/like',
  'PUT /api/v1/release-items/{releaseItemId}/card-reading/like',
  'DELETE /api/v1/release-items/{releaseItemId}/card-reading/like',
  'POST /api/v1/training-sessions/{sessionId}/questions/{questionId}/share-challenge',
  'GET /api/v1/share-challenges/{token}',
  'POST /api/v1/share-challenges/{token}/answers',
  'GET /api/v1/audio-assets/{audioAssetId}/playback',
  'GET /api/v1/me/wordbooks',
  'GET /api/v1/me/learning-state',
  'GET /api/v1/me/wordbooks/{wordbookId}/releases/{releaseId}/items/{releaseItemId}/learning-state',
  'POST /api/v1/training-sessions',
  'GET /api/v1/training-sessions/{sessionId}',
  'POST /api/v1/training-sessions/{sessionId}/events',
  'POST /api/v1/training-sessions/{sessionId}/questions/{questionId}/reports',
  'GET /api/v1/me/rewards',
  'PUT /api/v1/me/daily-goal',
  'GET /api/v1/me/entitlements',
  'GET /api/v1/me/goal-plan',
  'PUT /api/v1/me/goal-plan',
  'POST /api/v1/me/entitlements/redemptions',
  'POST /api/v1/me/goal-plan/answers',
  'POST /api/v1/me/practice-heartbeats',
  'GET /api/v1/me/reward-transactions',
  'GET /api/v1/buddies',
  'GET /api/v1/me/buddies',
  'POST /api/v1/me/buddies/claims',
  'PUT /api/v1/me/buddies/current',
  'GET /api/v1/me/buddies/{buddyId}/forms',
  'PUT /api/v1/me/buddies/{buddyId}/form',
  'POST /api/v1/me/buddies/redemptions',
  'GET /api/v1/me/bookmarks',
  'PUT /api/v1/me/bookmarks/{wordId}',
  'DELETE /api/v1/me/bookmarks/{wordId}',
  'PUT /api/v1/me/active-wordbook',
  'GET /api/v1/me/statistics',
  'GET /api/v1/me/today',
].sort()

function pathParameterNames(endpointPath: string) {
  return [...endpointPath.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]).sort()
}

function schemaPropertyNames(schema: { shape: Record<string, unknown> } | undefined) {
  return schema ? Object.keys(schema.shape).sort() : []
}

function requiresRequestId(schema: Record<string, unknown>): boolean {
  const required = Array.isArray(schema.required) ? schema.required : []
  if (required.includes('requestId')) return true
  for (const unionKey of ['anyOf', 'oneOf']) {
    const variants = schema[unionKey]
    if (Array.isArray(variants) && variants.length > 0) {
      return variants.every(
        (variant) =>
          typeof variant === 'object' &&
          variant !== null &&
          requiresRequestId(variant as Record<string, unknown>),
      )
    }
  }
  return false
}

function hasProperty(schema: Record<string, unknown>, property: string): boolean {
  if (schema.properties && typeof schema.properties === 'object' && property in schema.properties) {
    return true
  }
  return ['anyOf', 'oneOf'].some((unionKey) => {
    const variants = schema[unionKey]
    return (
      Array.isArray(variants) &&
      variants.some(
        (variant) =>
          typeof variant === 'object' &&
          variant !== null &&
          hasProperty(variant as Record<string, unknown>, property),
      )
    )
  })
}

describe('Client API contract registry', () => {
  it('accepts only null or an integer percentage for challenge answer accuracy', () => {
    const fixtures = generateClientApiFixtureDocument().fixtures
    const answered = fixtures.find((fixture) => fixture.name === 'share-challenge-answered-correct')
    const body = shareChallengeAnswerResponseV1Schema.parse(answered?.body)
    for (const questionAccuracy of [null, 0, 38, 100]) {
      expect(
        shareChallengeAnswerResponseV1Schema.safeParse({
          ...body,
          result: { ...body.result, questionAccuracy },
        }).success,
      ).toBe(true)
    }
    for (const questionAccuracy of [-1, 101, 38.5, '38', undefined]) {
      expect(
        shareChallengeAnswerResponseV1Schema.safeParse({
          ...body,
          result: { ...body.result, questionAccuracy },
        }).success,
      ).toBe(false)
    }
    const below = fixtures.find(
      (fixture) => fixture.name === 'share-challenge-answered-below-accuracy-threshold',
    )
    expect(
      shareChallengeAnswerResponseV1Schema.parse(below?.body).result.questionAccuracy,
    ).toBeNull()
  })

  it('enumerates every formal P0 endpoint exactly once and excludes status', () => {
    const endpoints = clientApiContractRegistry
      .map((endpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`)
      .sort()
    expect(endpoints).toEqual(expectedEndpoints)
    expect(new Set(endpoints).size).toBe(endpoints.length)
    expect(endpoints).not.toContain('GET /api/v1/status')
  })

  it('declares complete transport metadata and matching path parameter schemas', () => {
    const operationIds = new Set<string>()
    for (const endpoint of clientApiContractRegistry) {
      expect(operationIds.has(endpoint.operationId)).toBe(false)
      operationIds.add(endpoint.operationId)
      expect(clientApiAuthenticationModes).toContain(endpoint.authentication)
      expect(['none', 'required']).toContain(endpoint.idempotency)
      expect(endpoint.tags.length).toBeGreaterThan(0)
      expect(endpoint.errors.length).toBeGreaterThan(0)
      expect(schemaPropertyNames(endpoint.request?.path)).toEqual(pathParameterNames(endpoint.path))
      expect(new Set(endpoint.errors.map((error) => error.code)).size).toBe(endpoint.errors.length)
      for (const requestSchema of [
        endpoint.request?.path,
        endpoint.request?.query,
        endpoint.request?.body,
      ]) {
        if (requestSchema) expect(() => zodToOpenApiSchema(requestSchema)).not.toThrow()
      }
    }
  })

  it('requires requestId on every JSON success and the shared error shape', () => {
    for (const endpoint of clientApiContractRegistry) {
      if (endpoint.success.kind !== 'json') continue
      const schema = zodToOpenApiSchema(endpoint.success.schema)
      expect(requiresRequestId(schema), endpoint.operationId).toBe(true)
      expect(hasProperty(schema, 'data')).toBe(false)
    }
    const errorSchema = zodToOpenApiSchema(apiErrorSchema)
    expect(errorSchema.required).toEqual(['code', 'message', 'requestId'])
    expect(errorSchema.properties).toHaveProperty('details')
  })

  it('marks every replayable resource mutation with required idempotency', () => {
    const required = clientApiContractRegistry
      .filter((endpoint) => endpoint.idempotency === 'required')
      .map((endpoint) => endpoint.operationId)
      .sort()
    expect(required).toEqual(
      [
        'answerShareChallenge',
        'appendTrainingEvent',
        'bindMyWechatPhone',
        'cancelMyClosureRequest',
        'claimFreeBuddy',
        'createMyClosureRequest',
        'createOrResumeTrainingSession',
        'createStoreOrder',
        'issueShareChallenge',
        'likeCardReading',
        'redeemBuddy',
        'redeemEntitlementCode',
        'setMyDailyGoal',
        'updateMyGoalPlan',
        'submitMyGoalAnswers',
        'reportMyPracticeHeartbeat',
        'removeMyBookmark',
        'reportQuestionProblem',
        'setMyActiveWordbook',
        'setMyBookmark',
        'selectBuddy',
        'unlikeCardReading',
        'selectBuddyForm',
        'updateMyProfile',
        'uploadMyAvatar',
      ].sort(),
    )
  })
})

describe('Client API OpenAPI artifact', () => {
  it('generates OpenAPI 3.1 deterministically from the registry', () => {
    const first = serializeClientOpenApiDocument(generateClientOpenApiDocument())
    const second = serializeClientOpenApiDocument(generateClientOpenApiDocument())
    expect(first).toBe(second)
    const document = JSON.parse(first)
    expect(document.openapi).toBe('3.1.0')
    expect(document.info.version).toBe(clientApiVersion)
    expect(document.paths['/api/v1/status']).toBeUndefined()
    expect(document.paths['/api/v1/me/statistics'].get.parameters).toContainEqual(
      expect.objectContaining({ name: 'window', in: 'query', required: true }),
    )
    expect(document.paths['/api/v1/wordbooks'].get.responses['304']).toBeDefined()
    const audioPlayback = document.paths['/api/v1/audio-assets/{audioAssetId}/playback'].get
    expect(audioPlayback.security).toEqual([{ bearerAuth: [] }])
    expect(audioPlayback.responses['404']['x-error-codes']).toEqual(['MEDIA_NOT_AVAILABLE'])
    expect(audioPlayback.responses['503']['x-error-codes']).toContain(
      'MEDIA_TEMPORARILY_UNAVAILABLE',
    )
    expect(
      document.paths['/api/v1/wordbooks/{wordbookId}'].get.responses['304'].headers,
    ).toHaveProperty('X-Request-Id')
    const qqCallbackResponses = document.paths['/api/v1/auth/qq/callback'].get.responses
    expect(Object.keys(qqCallbackResponses)).toEqual(['302'])
    expect(qqCallbackResponses['302']['x-error-codes']).toContain('OAUTH_STATE_INVALID')
    const phoneBinding = document.paths['/api/v1/me/phone/wechat'].put
    expect(phoneBinding.description).toContain('不转移手机号、不合并账户')
    expect(phoneBinding.responses['409']['x-error-codes']).toContain('PHONE_ALREADY_BOUND')
    expect(
      phoneBinding.responses['409'].content['application/json'].examples.PHONE_ALREADY_BOUND.value,
    ).toEqual({
      code: 'PHONE_ALREADY_BOUND',
      message: '该手机号当前无法绑定',
      requestId: 'req_example',
    })
  })

  it('matches the committed generated artifact', async () => {
    const artifact = await readFile(path.resolve(process.cwd(), 'docs/api/openapi.v1.json'), 'utf8')
    expect(artifact).toBe(serializeClientOpenApiDocument())
  })
})
