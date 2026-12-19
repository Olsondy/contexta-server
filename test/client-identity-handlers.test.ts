import { describe, expect, it, vi } from 'vitest'
import {
  type ClientIdentityRuntime,
  handleCancelClosureRequest,
  handleCreateClosureRequest,
  handleCreateQqOAuthTransaction,
  handleExchangeQqHandoff,
  handleGetMe,
  handleQqOAuthCallback,
  handleRefreshQqSession,
  handleWechatLogin,
} from '@/modules/client-api/identity-handlers'
import type { LearnerAccount, LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import { LearnerProviderError } from '@/modules/learner-identity/provider-adapters'
import { createInMemoryUserAgreementAcceptanceRepository } from '@/modules/user-agreements/memory-repository'
import { createUserAgreementService } from '@/modules/user-agreements/service'

const now = new Date('2026-09-13T00:00:00.000Z')
const account: LearnerAccount = {
  id: 'account-1',
  status: 'active',
  securityVersion: 1,
  nickname: '学习者·ABCD',
  avatarPresetId: 'anonymous-avatar-01',
  customAvatarId: null,
  lastAuthenticatedAt: now,
  suspendedAt: null,
  closurePendingAt: null,
  closedAt: null,
  createdAt: now,
  updatedAt: now,
}
const client = {
  instanceId: 'client-instance-0001',
  runtime: 'devtools',
  platform: 'macos',
  appVersion: '1.0.0',
} as const

function runtime(service: Partial<LearnerIdentityService>): ClientIdentityRuntime {
  return {
    service: service as LearnerIdentityService,
    qqProvider: {
      identityAdapter: {
        async resolveIdentity() {
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'qq-user' }
        },
      },
      buildAuthorizationUrl(state) {
        return `https://graph.qq.com/oauth2.0/authorize?state=${encodeURIComponent(state)}`
      },
    },
    qqProviderCallbackUrl: 'https://api.example.com/api/v1/auth/qq/callback',
    h5QqCallbackUrl: 'https://h5.example.com/auth/qq/callback',
    allowedH5Origin: 'https://h5.example.com',
    publicAssetOrigin: 'https://api.example.com',
    userAgreements: createUserAgreementService({
      repository: createInMemoryUserAgreementAcceptanceRepository(),
      currentVersion: () => '2026-11-27',
    }),
    avatars: {
      async uploadAvatar() {
        throw new Error('not used')
      },
      async readAvatar() {
        throw new Error('not used')
      },
      async resetAvatar() {
        throw new Error('not used')
      },
    },
    secureCookies: true,
  }
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://api.example.com${path}`, init)
}

describe('Client identity HTTP handlers', () => {
  it('returns a seven-day WeChat bearer result without any refresh credential', async () => {
    const loginWithWechat = vi.fn(async () => ({
      purpose: 'login' as const,
      account,
      created: false,
      accessToken: 'wechat-access',
      accessTokenExpiresAt: new Date('2026-09-20T00:00:00.000Z'),
      sessionId: 'session-1',
    }))
    const response = await handleWechatLogin(
      request('/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.9, 120.229.0.1',
        },
        body: JSON.stringify({ code: 'wx-code', client }),
      }),
      runtime({ loginWithWechat }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('set-cookie')).toBeNull()
    const body = await response.json()
    expect(body).toMatchObject({
      purpose: 'login',
      accessToken: 'wechat-access',
      account: {
        accountId: 'account-1',
        avatar: {
          presetId: 'anonymous-avatar-01',
          url: 'https://api.example.com/avatars/v1/anonymous-avatar-01.webp',
        },
      },
    })
    expect(body).not.toHaveProperty('refreshToken')
    expect(body.requestId).toEqual(expect.any(String))
    expect(loginWithWechat).toHaveBeenCalledWith('wx-code', 'login', client, '120.229.0.1', null)
  })

  it('passes the launch source and drops unusable values without failing the login', async () => {
    const loginWithWechat = vi.fn(async () => ({
      purpose: 'login' as const,
      account,
      created: true,
      accessToken: 'wechat-access',
      accessTokenExpiresAt: new Date('2026-09-20T00:00:00.000Z'),
      sessionId: 'session-1',
    }))
    const login = (acquisition: unknown) =>
      handleWechatLogin(
        request('/api/v1/auth/wechat/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'wx-code', acquisition }),
        }),
        runtime({ loginWithWechat }),
      )

    expect((await login({ scene: 1047, channel: 'xhs-1201-a' })).status).toBe(200)
    expect(loginWithWechat).toHaveBeenLastCalledWith('wx-code', 'login', undefined, null, {
      scene: 1047,
      channel: 'xhs-1201-a',
      shareToken: null,
    })
    expect((await login({ scene: 1047, channel: 'Not Valid!' })).status).toBe(200)
    expect(loginWithWechat).toHaveBeenLastCalledWith('wx-code', 'login', undefined, null, {
      scene: 1047,
      channel: null,
      shareToken: null,
    })
    expect((await login({ scene: 1007, shareToken: 'q8Zt3vN0bW1yR4cK7mXp2A' })).status).toBe(200)
    expect(loginWithWechat).toHaveBeenLastCalledWith('wx-code', 'login', undefined, null, {
      scene: 1007,
      channel: null,
      shareToken: 'q8Zt3vN0bW1yR4cK7mXp2A',
    })
    expect((await login({ scene: 1007, shareToken: 'not a token' })).status).toBe(200)
    expect(loginWithWechat).toHaveBeenLastCalledWith('wx-code', 'login', undefined, null, {
      scene: 1007,
      channel: null,
      shareToken: null,
    })
    expect((await login({ scene: 1.5, channel: '' })).status).toBe(200)
    expect(loginWithWechat).toHaveBeenLastCalledWith('wx-code', 'login', undefined, null, null)
  })

  it('uses WeChat reauthentication to issue only a closure token', async () => {
    const loginWithWechat = vi.fn(async () => ({
      purpose: 'accountClosure' as const,
      account,
      closureReauthToken: 'wechat-closure-reauth',
      expiresAt: new Date('2026-09-13T00:10:00.000Z'),
    }))
    const response = await handleWechatLogin(
      request('/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'wx-code', purpose: 'account-closure' }),
      }),
      runtime({ loginWithWechat }),
    )

    expect(loginWithWechat).toHaveBeenCalledWith('wx-code', 'accountClosure', undefined, null, null)
    expect(await response.json()).toMatchObject({
      purpose: 'accountClosure',
      closureReauthToken: 'wechat-closure-reauth',
    })
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  it('rejects malformed input with the shared safe error envelope', async () => {
    const response = await handleWechatLogin(
      request('/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: '' }),
      }),
      runtime({}),
    )

    expect(response.status).toBe(422)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      code: 'INVALID_REQUEST',
      message: '请求内容无效',
      requestId: expect.any(String),
    })
  })

  it('rejects a service result that violates the public response contract', async () => {
    const response = await handleWechatLogin(
      request('/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'wx-code' }),
      }),
      runtime({
        async loginWithWechat() {
          return {
            purpose: 'login',
            account,
            accessToken: 'wechat-access',
            accessTokenExpiresAt: now,
          } as never
        },
      }),
    )

    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ code: 'INTERNAL_ERROR' })
  })

  it('creates QQ transactions only for the configured H5 Origin and fixed callback', async () => {
    const beginQqOAuth = vi.fn(async () => ({ state: 'server-state', expiresAt: now }))
    const configuredRuntime = runtime({ beginQqOAuth })
    const response = await handleCreateQqOAuthTransaction(
      request('/api/v1/auth/qq/transactions', {
        method: 'POST',
        headers: {
          origin: 'https://h5.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ purpose: 'login', codeChallenge: 'a'.repeat(43) }),
      }),
      configuredRuntime,
    )

    expect(response.status).toBe(201)
    expect(response.headers.get('access-control-allow-origin')).toBe('https://h5.example.com')
    expect(beginQqOAuth).toHaveBeenCalledWith({
      purpose: 'login',
      codeChallenge: 'a'.repeat(43),
      callbackContext: 'https://api.example.com/api/v1/auth/qq/callback',
    })
    const body = await response.json()
    expect(body.authorizationUrl).toContain('state=server-state')
    expect(body.authorizationUrl).not.toContain('returnUrl')
  })

  it('redirects QQ callback with only the short handoff code', async () => {
    const response = await handleQqOAuthCallback(
      request('/api/v1/auth/qq/callback?code=qq-code&state=server-state'),
      runtime({
        async completeQqOAuthCallback() {
          return { handoffCode: 'one-use-handoff', expiresAt: now }
        },
      }),
    )

    expect(response.status).toBe(302)
    expect(response.headers.get('x-request-id')).toMatch(/^req_/)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.origin + location.pathname).toBe('https://h5.example.com/auth/qq/callback')
    expect(Object.fromEntries(location.searchParams)).toEqual({ handoffCode: 'one-use-handoff' })
    expect(location.toString()).not.toContain('accessToken')
    expect(location.toString()).not.toContain('refreshToken')
  })

  it('redirects QQ callback failures with only a stable error code', async () => {
    const response = await handleQqOAuthCallback(
      request('/api/v1/auth/qq/callback?error=access_denied&state=server-state'),
      runtime({}),
    )

    const location = new URL(response.headers.get('location') ?? '')
    expect(Object.fromEntries(location.searchParams)).toEqual({ error: 'OAUTH_PROVIDER_DENIED' })
    expect(location.toString()).not.toContain('access_denied')
  })

  it('keeps QQ refresh credentials in a restricted host-only cookie', async () => {
    const response = await handleExchangeQqHandoff(
      request('/api/v1/auth/qq/handoffs/exchange', {
        method: 'POST',
        headers: {
          origin: 'https://h5.example.com',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ handoffCode: 'handoff', codeVerifier: 'v'.repeat(43) }),
      }),
      runtime({
        async exchangeQqHandoff() {
          return {
            purpose: 'login',
            account,
            accessToken: 'qq-access',
            accessTokenExpiresAt: now,
            sessionId: 'session-qq',
            refreshToken: 'qq-refresh',
            refreshIdleExpiresAt: new Date('2026-10-13T00:00:00.000Z'),
            refreshAbsoluteExpiresAt: new Date('2027-03-12T00:00:00.000Z'),
          }
        },
      }),
    )

    const cookie = response.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('contexta_refresh=qq-refresh')
    expect(cookie).toContain('Path=/api/v1/auth')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=lax')
    expect(cookie).not.toContain('Domain=')
    const body = await response.json()
    expect(body).not.toHaveProperty('refreshToken')
    expect(body).not.toHaveProperty('refreshAbsoluteExpiresAt')
  })

  it('requires the exact H5 Origin before consuming a refresh cookie', async () => {
    const refreshQqSession = vi.fn()
    const response = await handleRefreshQqSession(
      request('/api/v1/auth/refresh', {
        method: 'POST',
        headers: {
          origin: 'https://attacker.example',
          cookie: 'contexta_refresh=secret',
        },
      }),
      runtime({ refreshQqSession }),
    )

    expect(response.status).toBe(401)
    expect(refreshQqSession).not.toHaveBeenCalled()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('maps GET me to profile fields without exposing provider subjects', async () => {
    const accessPrincipal = {
      account,
      session: {
        id: 'session-1',
        accountId: account.id,
        channel: 'wechat' as const,
        familyId: 'family-1',
        securityVersion: 1,
        client: null,
        issuedAt: now,
        lastUsedAt: now,
        revokedAt: null,
      },
    }
    const response = await handleGetMe(
      request('/api/v1/me', { headers: { authorization: 'Bearer token' } }),
      runtime({
        async authenticateAccessToken() {
          return accessPrincipal
        },
        async getProfile() {
          return {
            accountId: account.id,
            nickname: '新昵称',
            avatarPresetId: 'anonymous-avatar-02',
            customAvatarId: null,
            loginProviders: ['wechat'],
            maskedPhone: '+86 138****8000',
          }
        },
      }),
    )

    const body = await response.json()
    expect(body).toMatchObject({
      account: {
        nickname: '新昵称',
        avatar: { presetId: 'anonymous-avatar-02' },
        loginProviders: ['wechat'],
        maskedPhone: '+86 138****8000',
      },
      userAgreement: {
        currentVersion: '2026-11-27',
        acceptedVersion: null,
        acceptanceRequired: true,
      },
    })
    expect(JSON.stringify(body)).not.toContain('providerSubject')
  })

  it('returns a distinct error when an ordinary access token belongs to closure-pending state', async () => {
    const response = await handleGetMe(
      request('/api/v1/me', { headers: { authorization: 'Bearer token' } }),
      runtime({
        async authenticateAccessToken() {
          throw new LearnerIdentityError('closure pending', 'ACCOUNT_CLOSURE_PENDING')
        },
      }),
    )

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'ACCOUNT_CLOSURE_PENDING' })
  })

  it('keeps a Provider outage distinct from an invalid WeChat code', async () => {
    const response = await handleWechatLogin(
      request('/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'fresh-wechat-code' }),
      }),
      runtime({
        async loginWithWechat() {
          throw new LearnerProviderError('UNAVAILABLE')
        },
      }),
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  })

  it('cancels closure without returning or issuing a Client Session', async () => {
    const cancelClosure = vi.fn(async () => ({
      closureRequestId: 'closure-1',
      priorStatus: 'active' as const,
      account,
    }))
    const response = await handleCancelClosureRequest(
      request('/api/v1/me/closure-requests/closure-1/cancel', {
        method: 'POST',
        headers: {
          authorization: 'Bearer closure-action',
          'idempotency-key': 'cancel-once',
        },
      }),
      { closureRequestId: 'closure-1' },
      runtime({ cancelClosure }),
    )

    expect(cancelClosure).toHaveBeenCalledWith({
      closureRequestId: 'closure-1',
      closureActionToken: 'closure-action',
      idempotencyKey: 'cancel-once',
    })
    const body = await response.json()
    expect(body).toMatchObject({
      closureRequestId: 'closure-1',
      status: 'cancelled',
      accountStatus: 'active',
    })
    expect(body).not.toHaveProperty('accessToken')
    expect(body).not.toHaveProperty('sessionId')
  })

  it('creates closure with a provider-neutral token and forwards idempotency', async () => {
    const initiateClosure = vi.fn(async () => ({
      id: 'closure-1',
      accountId: account.id,
      priorStatus: 'active' as const,
      status: 'pending' as const,
      requestedAt: now,
      scheduledFor: new Date('2026-09-20T00:00:00.000Z'),
      cancelledAt: null,
      completedAt: null,
    }))
    const response = await handleCreateClosureRequest(
      request('/api/v1/me/closure-requests', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'closure-once',
        },
        body: JSON.stringify({ closureReauthToken: 'reauth-token', confirmed: true }),
      }),
      runtime({ initiateClosure }),
    )

    expect(initiateClosure).toHaveBeenCalledWith({
      closureReauthToken: 'reauth-token',
      confirmed: true,
      idempotencyKey: 'closure-once',
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      closureRequestId: 'closure-1',
      status: 'pending',
    })
  })

  it('returns the latest closure state when an idempotent create request is replayed', async () => {
    const response = await handleCreateClosureRequest(
      request('/api/v1/me/closure-requests', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'closure-once',
        },
        body: JSON.stringify({ closureReauthToken: 'reauth-token', confirmed: true }),
      }),
      runtime({
        async initiateClosure() {
          return {
            id: 'closure-1',
            accountId: account.id,
            priorStatus: 'active',
            status: 'cancelled',
            requestedAt: now,
            scheduledFor: new Date('2026-09-20T00:00:00.000Z'),
            cancelledAt: new Date('2026-09-14T00:00:00.000Z'),
            completedAt: null,
          }
        },
      }),
    )

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      closureRequestId: 'closure-1',
      status: 'cancelled',
    })
  })
})
