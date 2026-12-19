import { describe, expect, it, vi } from 'vitest'
import { handleWechatLogin } from '@/modules/client-api/identity-handlers'
import {
  type ClientLegalRuntime,
  handleAcceptUserAgreement,
  handleGetUserAgreement,
} from '@/modules/client-api/legal-handlers'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { createInMemoryUserAgreementAcceptanceRepository } from '@/modules/user-agreements/memory-repository'
import { createUserAgreementService } from '@/modules/user-agreements/service'

const document = {
  version: '2026-11-27',
  effectiveDate: '2026-11-27',
  title: '用户服务协议',
  preamble: ['前言。'],
  sections: [{ title: '一、服务内容', paragraphs: ['第一条。'] }],
}

function setup(version = '2026-11-27') {
  const repository = createInMemoryUserAgreementAcceptanceRepository()
  let currentVersion = version
  const userAgreements = createUserAgreementService({
    repository,
    currentVersion: () => currentVersion,
    document: () => ({ ...document, version: currentVersion }),
  })
  const runtime: ClientLegalRuntime = {
    learnerIdentity: {
      async authenticateAccessToken() {
        return { account: { id: 'account-1' } } as never
      },
    },
    userAgreements,
  }
  return {
    repository,
    runtime,
    userAgreements,
    publish(next: string) {
      currentVersion = next
    },
  }
}

function accept(runtime: ClientLegalRuntime, version: string) {
  return handleAcceptUserAgreement(
    new Request('http://127.0.0.1:3100/api/v1/me/user-agreement-acceptance', {
      method: 'PUT',
      headers: { authorization: 'Bearer token', 'content-type': 'application/json' },
      body: JSON.stringify({ version }),
    }),
    runtime,
  )
}

describe('User Agreement Client API (ADR 0102)', () => {
  it('serves the current agreement publicly and revalidates by ETag', async () => {
    const { runtime } = setup()
    const first = await handleGetUserAgreement(
      new Request('http://127.0.0.1:3100/api/v1/legal/user-agreement'),
      runtime,
    )
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ agreement: document })
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()

    const second = await handleGetUserAgreement(
      new Request('http://127.0.0.1:3100/api/v1/legal/user-agreement', {
        headers: { 'if-none-match': etag ?? '' },
      }),
      runtime,
    )
    expect(second.status).toBe(304)
  })

  it('requires acceptance until the current version is accepted, once', async () => {
    const { runtime, repository, userAgreements } = setup()
    expect(await userAgreements.state('account-1')).toEqual({
      currentVersion: '2026-11-27',
      acceptedVersion: null,
      acceptanceRequired: true,
    })

    const response = await accept(runtime, '2026-11-27')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      userAgreement: {
        currentVersion: '2026-11-27',
        acceptedVersion: '2026-11-27',
        acceptanceRequired: false,
      },
    })
    expect((await accept(runtime, '2026-11-27')).status).toBe(200)
    expect(repository.rows).toHaveLength(1)
    expect(repository.rows[0]).toMatchObject({ source: 'prompt' })
  })

  it('rejects an outdated version and asks again after a new version ships', async () => {
    const { runtime, userAgreements, publish } = setup()
    await accept(runtime, '2026-11-27')
    publish('2027-03-01')

    expect(await userAgreements.state('account-1')).toEqual({
      currentVersion: '2027-03-01',
      acceptedVersion: '2026-11-27',
      acceptanceRequired: true,
    })
    const outdated = await accept(runtime, '2026-11-27')
    expect(outdated.status).toBe(409)
    expect(await outdated.json()).toMatchObject({
      code: 'USER_AGREEMENT_VERSION_OUTDATED',
      details: { currentVersion: '2027-03-01' },
    })
  })

  it('rejects a malformed version', async () => {
    const { runtime } = setup()
    expect((await accept(runtime, 'latest')).status).toBe(422)
  })
})

describe('User Agreement accepted at WeChat login (ADR 0102)', () => {
  const account = {
    id: 'account-1',
    status: 'active',
    securityVersion: 1,
    nickname: '学习者·ABCD',
    avatarPresetId: 'anonymous-avatar-01',
    customAvatarId: null,
  }

  function login(version: string | undefined, runtimeOverrides: { accept?: () => never } = {}) {
    const { repository, userAgreements } = setup()
    const loginWithWechat = vi.fn(async () => ({
      purpose: 'login' as const,
      account,
      accessToken: 'wechat-access',
      accessTokenExpiresAt: '2026-11-27T01:00:00.000Z',
      sessionId: 'session-1',
    }))
    const response = handleWechatLogin(
      new Request('http://127.0.0.1:3100/api/v1/auth/wechat/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: 'wx-code',
          ...(version ? { acceptedUserAgreementVersion: version } : {}),
        }),
      }),
      {
        service: { loginWithWechat } as unknown as LearnerIdentityService,
        avatars: {} as never,
        qqProvider: null,
        qqProviderCallbackUrl: null,
        h5QqCallbackUrl: null,
        publicAssetOrigin: 'https://api.example.com',
        secureCookies: true,
        userAgreements: runtimeOverrides.accept
          ? { ...userAgreements, accept: runtimeOverrides.accept }
          : userAgreements,
      },
    )
    return { response, repository }
  }

  it('records the ticked current version as a login acceptance', async () => {
    const { response, repository } = login('2026-11-27')
    expect((await response).status).toBe(200)
    expect(repository.rows).toEqual([
      expect.objectContaining({ accountId: 'account-1', version: '2026-11-27', source: 'login' }),
    ])
  })

  it('signs in without recording an outdated version or when recording fails', async () => {
    const outdated = login('2026-01-01')
    expect((await outdated.response).status).toBe(200)
    expect(outdated.repository.rows).toEqual([])

    const failing = login('2026-11-27', {
      accept: () => {
        throw new Error('database unavailable')
      },
    })
    expect((await failing.response).status).toBe(200)
  })

  it('records nothing for silent sign-in', async () => {
    const { response, repository } = login(undefined)
    expect((await response).status).toBe(200)
    expect(repository.rows).toEqual([])
  })
})
