import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPkceS256Challenge } from '@/modules/learner-identity/oauth'
import { createIsolatedLearnerRepository } from './fixtures/isolated-learner-repository'

function requireEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for learner identity integration tests`)
  return value
}

const host = requireEnvironment('CONTEXTA_DATABASE_HOST')
const port = requireEnvironment('CONTEXTA_DATABASE_PORT')
const database = requireEnvironment('CONTEXTA_DATABASE_NAME')
const appRole = requireEnvironment('CONTEXTA_APP_ROLE')
const appPassword = requireEnvironment('CONTEXTA_APP_PASSWORD')
const migratorRole = requireEnvironment('CONTEXTA_MIGRATOR_ROLE')
const migratorPassword = requireEnvironment('CONTEXTA_MIGRATOR_PASSWORD')

if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('Learner identity integration tests require local PostgreSQL')
}

function connectionUrl(role: string, password: string): string {
  const url = new URL('postgres://localhost')
  url.username = role
  url.password = password
  url.hostname = host
  url.port = port
  url.pathname = database
  url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
  return url.toString()
}

const appUrl = connectionUrl(appRole, appPassword)
const migratorUrl = connectionUrl(migratorRole, migratorPassword)
process.env.DATABASE_URL = appUrl
process.env.BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ?? 'learner-integration-secret-at-least-32-characters'

const subjectDigestKey = Buffer.alloc(32, 9).toString('base64')
const appSql = postgres(appUrl, { max: 4, prepare: false })
const migratorSql = postgres(migratorUrl, { max: 1, prepare: false })
const accountIds: string[] = []

type LearnerIdentityModule = typeof import('@/modules/learner-identity')
let learner: LearnerIdentityModule
let adminUserId = ''

beforeAll(async () => {
  learner = await import('@/modules/learner-identity')
  const [admin] = await appSql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Learner identity integration tests require an administrator')
  adminUserId = admin.id
})

afterAll(async () => {
  if (accountIds.length > 0) {
    await migratorSql`delete from learner_identity_events where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_anonymous_closure_facts where tombstone_account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_closure_requests where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learning_reward_badges where account_id in ${migratorSql(accountIds)}`
    await migratorSql`delete from learner_accounts where id in ${migratorSql(accountIds)}`
  }
  await appSql.end()
  await migratorSql.end()
  const databaseClient = await import('@/db/client')
  await databaseClient.sql.end()
})

function track(accountId: string): string {
  accountIds.push(accountId)
  return accountId
}

function adminActor() {
  return { adminUserId, role: 'admin' as const, requestId: `learner-integration-${randomUUID()}` }
}

describe('learner identity PostgreSQL invariants', () => {
  it('previews and idempotently backfills welcome with the original registration date', async () => {
    const { backfillAccountWelcome } = await import('@/modules/learning-rewards/welcome-backfill')
    const service = learner.createLearnerIdentityService({
      repository: createIsolatedLearnerRepository(appSql),
      subjectDigestKey,
    })
    const { account } = await service.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'welcome-backfill',
      providerSubject: randomUUID(),
    })
    track(account.id)
    const originalDate = new Date('2023-01-02T03:00:00Z')
    await migratorSql`delete from learning_reward_badges where account_id = ${account.id}`
    await migratorSql`update learner_accounts set created_at = ${originalDate} where id = ${account.id}`
    const scope = { accountIds: [account.id], batchSize: 1 }
    const at = new Date('2026-10-15T04:00:00Z')
    expect(await backfillAccountWelcome(scope, () => at)).toMatchObject({
      mode: 'preview',
      eligible: 1,
      granted: 0,
      failed: 0,
    })
    expect(
      await appSql`select badge_id from learning_reward_badges where account_id=${account.id}`,
    ).toHaveLength(0)
    const results = await Promise.all([
      backfillAccountWelcome({ ...scope, apply: true }, () => at),
      backfillAccountWelcome({ ...scope, apply: true }, () => at),
    ])
    expect(results.reduce((sum, result) => sum + result.granted, 0)).toBe(1)
    expect(results.every((result) => result.failed === 0)).toBe(true)
    expect(await backfillAccountWelcome({ ...scope, apply: true }, () => at)).toMatchObject({
      granted: 0,
      skipped: 1,
      failed: 0,
    })
    expect(
      await appSql`select granted_at from learning_reward_badges where account_id=${account.id}`,
    ).toEqual([{ granted_at: originalDate }])
    expect(
      await appSql`select occurred_at from learner_identity_events
      where account_id=${account.id} and action='learner.badge.welcome_backfilled'`,
    ).toEqual([{ occurred_at: at }])
  })

  it('never recreates welcome after finalization has begun or learning cleanup committed', async () => {
    const { backfillAccountWelcome } = await import('@/modules/learning-rewards/welcome-backfill')
    let at = new Date('2026-10-15T00:00:00Z')
    const providerSubject = randomUUID()
    const service = learner.createLearnerIdentityService({
      repository: createIsolatedLearnerRepository(appSql),
      subjectDigestKey,
      now: () => at,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'backfill-closure', providerSubject }
        },
      },
    })
    const login = await service.loginWithWechat('code')
    if (login.purpose !== 'login') throw new Error('Expected login')
    const accountId = track(login.account.id)
    const reauth = await service.loginWithWechat('code', 'accountClosure')
    if (reauth.purpose !== 'accountClosure') throw new Error('Expected closure proof')
    const closure = await service.initiateClosure({
      closureReauthToken: reauth.closureReauthToken,
      confirmed: true,
      idempotencyKey: `welcome-close-${randomUUID()}`,
    })
    await migratorSql`delete from learning_reward_badges where account_id=${accountId}`
    const scope = { apply: true, accountIds: [accountId] }
    // A marked Participant prevents reintroduction even while account status stays pending.
    await migratorSql`update learner_closure_participant_states set completed_at=${at}
      where closure_request_id=${closure.id}`
    expect(await backfillAccountWelcome(scope, () => at)).toMatchObject({ granted: 0, skipped: 1 })
    await migratorSql`update learner_closure_participant_states set completed_at=null
      where closure_request_id=${closure.id}`
    await migratorSql`update learner_closure_requests set status='finalizing'
      where id=${closure.id}`
    expect(await backfillAccountWelcome(scope, () => at)).toMatchObject({ granted: 0, skipped: 1 })
    // Retried finalization may return to pending, but it has already passed the deadline.
    await migratorSql`update learner_closure_requests set status='pending' where id=${closure.id}`
    at = new Date(at.getTime() + 8 * 24 * 60 * 60_000)
    expect(await backfillAccountWelcome(scope, () => at)).toMatchObject({ granted: 0, skipped: 1 })
    expect(
      await appSql`select badge_id from learning_reward_badges where account_id=${accountId}`,
    ).toHaveLength(0)
  })
  it('resolves concurrent first login to one protected external identity', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const service = learner.createLearnerIdentityService({ repository, subjectDigestKey })
    const providerSubject = `wechat-${randomUUID()}`

    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        service.resolveProviderAccount({
          provider: 'wechat',
          providerAppId: 'integration-wechat-app',
          providerSubject,
        }),
      ),
    )
    const ids = new Set(results.map((result) => result.account.id))
    expect(ids.size).toBe(1)
    const accountId = track(results[0]?.account.id ?? '')
    expect(results.filter((result) => result.created)).toHaveLength(1)
    const welcome = await appSql<Array<{ badgeId: string; grantedAt: Date }>>`
      select badge_id as "badgeId", granted_at as "grantedAt"
      from learning_reward_badges where account_id = ${accountId}`
    expect(welcome).toEqual([
      { badgeId: 'accountWelcome', grantedAt: results[0]?.account.createdAt },
    ])

    const [identity] = await appSql<
      Array<{ providerSubjectDigest: string; protectedSubject: string | null }>
    >`
      select
        provider_subject_digest as "providerSubjectDigest",
        protected_subject as "protectedSubject"
      from learner_external_identities
      where account_id = ${accountId}
    `
    expect(identity?.providerSubjectDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(identity?.providerSubjectDigest).not.toContain(providerSubject)
    expect(identity?.protectedSubject).toBeNull()
  })

  it('stores the first-touch acquisition source only when the account is created', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const service = learner.createLearnerIdentityService({ repository, subjectDigestKey })
    const providerSubject = `wechat-${randomUUID()}`
    const identity = {
      provider: 'wechat' as const,
      providerAppId: 'integration-wechat-app',
      providerSubject,
    }
    const first = await service.resolveProviderAccount({
      ...identity,
      acquisition: { scene: 1047, channel: 'xhs-1201-a', shareToken: null },
    })
    const accountId = track(first.account.id)
    expect(first.created).toBe(true)
    const again = await service.resolveProviderAccount({
      ...identity,
      acquisition: { scene: 1007, channel: 'other', shareToken: null },
    })
    expect(again).toMatchObject({ created: false, account: { id: accountId } })
    const [stored] = await appSql<Array<{ scene: number | null; channel: string | null }>>`
      select acquisition_scene as scene, acquisition_channel as channel
      from learner_accounts where id = ${accountId}`
    expect(stored).toEqual({ scene: 1047, channel: 'xhs-1201-a' })
    await expect(
      appSql`update learner_accounts set acquisition_channel = 'Bad Channel' where id = ${accountId}`,
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('replaces the active session when the same WeChat installation logs in again', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const providerSubject = `wechat-session-${randomUUID()}`
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'integration-wechat-app',
            providerSubject,
          }
        },
      },
    })
    const client = {
      instanceId: `client-${randomUUID()}`,
      runtime: 'device',
      platform: 'ios',
      appVersion: '1.0.0',
    } as const
    const first = await service.loginWithWechat('first-code', 'login', client)
    const second = await service.loginWithWechat('second-code', 'login', client)
    if (first.purpose !== 'login' || second.purpose !== 'login') {
      throw new Error('Expected WeChat login results')
    }
    track(first.account.id)

    await expect(service.authenticateAccessToken(first.accessToken)).rejects.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
    })
    await expect(service.authenticateAccessToken(second.accessToken)).resolves.toMatchObject({
      session: { id: second.sessionId, client },
    })
    const sessions = await appSql<
      Array<{
        id: string
        clientInstanceId: string | null
        revokedAt: Date | null
        revokeReasonCode: string | null
      }>
    >`
      select
        id,
        client_instance_id as "clientInstanceId",
        revoked_at as "revokedAt",
        revoke_reason_code as "revokeReasonCode"
      from learner_client_sessions
      where account_id = ${first.account.id}
    `
    expect(sessions).toHaveLength(2)
    expect(sessions.find((session) => session.id === first.sessionId)).toMatchObject({
      id: first.sessionId,
      clientInstanceId: client.instanceId,
      revokedAt: expect.any(Date),
      revokeReasonCode: 'replaced_by_client_instance_login',
    })
    expect(sessions.find((session) => session.id === second.sessionId)).toMatchObject({
      id: second.sessionId,
      clientInstanceId: client.instanceId,
      revokedAt: null,
      revokeReasonCode: null,
    })
  })

  it('rotates QQ refresh credentials, tolerates the grace retry, then revokes on replay', async () => {
    let currentTime = new Date('2026-09-12T08:00:00.000Z')
    const repository = createIsolatedLearnerRepository(appSql)
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => currentTime,
      qqAdapter: {
        async resolveIdentity() {
          return {
            provider: 'qq',
            providerAppId: 'integration-qq-app',
            providerSubject: `qq-${randomUUID()}`,
          }
        },
      },
    })
    const verifier = 'a'.repeat(43)
    const challenge = createPkceS256Challenge(verifier)
    if (!challenge) throw new Error('Integration PKCE verifier is invalid')
    const started = await service.beginQqOAuth({
      purpose: 'login',
      codeChallenge: challenge,
      callbackContext: 'integration-qq-callback',
    })
    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'integration-qq-code',
      callbackContext: 'integration-qq-callback',
    })
    const login = await service.exchangeQqHandoff(callback.handoffCode, verifier)
    if (login.purpose !== 'login') throw new Error('Expected QQ login result')
    track(login.account.id)

    const [rotated, graceRetry] = await Promise.all([
      service.refreshQqSession(login.refreshToken),
      service.refreshQqSession(login.refreshToken),
    ])
    expect(graceRetry).toEqual(rotated)
    currentTime = new Date(currentTime.getTime() + 10_001)
    await expect(service.refreshQqSession(login.refreshToken)).rejects.toMatchObject({
      code: 'REFRESH_TOKEN_REUSED',
    })
    const [session] = await appSql<Array<{ revokedAt: Date | null }>>`
      select revoked_at as "revokedAt"
      from learner_client_sessions
      where id = ${login.sessionId}
    `
    expect(session?.revokedAt).toEqual(currentTime)
  })

  it('enforces one active verified phone across concurrent accounts without enumeration', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const phone = `+861${String(Date.now()).slice(-10)}`
    let phoneProviderCalls = 0
    const createWechatService = (providerSubject: string) =>
      learner.createLearnerIdentityService({
        repository,
        subjectDigestKey,
        wechatAdapter: {
          async resolveIdentity() {
            return { provider: 'wechat', providerAppId: 'phone-app', providerSubject }
          },
        },
        wechatPhoneAdapter: {
          async resolvePhoneNumber() {
            phoneProviderCalls += 1
            return { e164PhoneNumber: phone }
          },
        },
      })
    const firstService = createWechatService(`phone-owner-a-${randomUUID()}`)
    const secondService = createWechatService(`phone-owner-b-${randomUUID()}`)
    const firstLogin = await firstService.loginWithWechat('wechat-code-a')
    const secondLogin = await secondService.loginWithWechat('wechat-code-b')
    if (firstLogin.purpose !== 'login' || secondLogin.purpose !== 'login') {
      throw new Error('Expected WeChat login results')
    }
    track(firstLogin.account.id)
    track(secondLogin.account.id)
    const firstPrincipal = await firstService.authenticateAccessToken(firstLogin.accessToken)
    const secondPrincipal = await secondService.authenticateAccessToken(secondLogin.accessToken)
    const firstIdempotencyKey = `bind-phone-a-${randomUUID()}`
    const secondIdempotencyKey = `bind-phone-b-${randomUUID()}`

    const results = await Promise.allSettled([
      firstService.bindWechatPhone({
        principal: firstPrincipal,
        phoneCode: 'phone-code-a',
        idempotencyKey: firstIdempotencyKey,
      }),
      secondService.bindWechatPhone({
        principal: secondPrincipal,
        phoneCode: 'phone-code-b',
        idempotencyKey: secondIdempotencyKey,
      }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'PHONE_ALREADY_BOUND', message: '该手机号当前无法绑定' },
    })
    const winner =
      results[0]?.status === 'fulfilled'
        ? {
            service: firstService,
            principal: firstPrincipal,
            phoneCode: 'phone-code-a',
            idempotencyKey: firstIdempotencyKey,
            profile: results[0].value,
          }
        : {
            service: secondService,
            principal: secondPrincipal,
            phoneCode: 'phone-code-b',
            idempotencyKey: secondIdempotencyKey,
            profile: results[1]?.status === 'fulfilled' ? results[1].value : null,
          }
    if (!winner.profile) throw new Error('Expected one successful phone owner')
    await expect(
      winner.service.bindWechatPhone({
        principal: winner.principal,
        phoneCode: winner.phoneCode,
        idempotencyKey: winner.idempotencyKey,
      }),
    ).resolves.toEqual(winner.profile)
    expect(phoneProviderCalls).toBe(2)
    await expect(
      winner.service.bindWechatPhone({
        principal: winner.principal,
        phoneCode: 'different-request-code',
        idempotencyKey: winner.idempotencyKey,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    expect(phoneProviderCalls).toBe(2)
  })

  it('requires WeChat reauthentication for a phone replacement and preserves binding history', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const suffix = String(Date.now()).slice(-8)
    const firstPhone = `+86130${suffix}`
    const secondPhone = `+86131${suffix}`
    const providerSubject = `phone-rebind-${randomUUID()}`
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'phone-rebind-app', providerSubject }
        },
      },
      wechatPhoneAdapter: {
        async resolvePhoneNumber(phoneCode) {
          return { e164PhoneNumber: phoneCode === 'first-phone-code' ? firstPhone : secondPhone }
        },
      },
    })
    const login = await service.loginWithWechat('wechat-login-code')
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    track(login.account.id)
    const principal = await service.authenticateAccessToken(login.accessToken)

    await service.bindWechatPhone({
      principal,
      phoneCode: 'first-phone-code',
      idempotencyKey: `phone-first-${randomUUID()}`,
    })
    await expect(
      service.bindWechatPhone({
        principal,
        phoneCode: 'second-phone-code',
        idempotencyKey: `phone-rebind-without-login-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' })
    const rebound = await service.bindWechatPhone({
      principal,
      phoneCode: 'second-phone-code',
      loginCode: 'fresh-wechat-login-code',
      idempotencyKey: `phone-rebind-${randomUUID()}`,
    })
    expect(rebound.maskedPhone).toBe(`尾号 ${secondPhone.slice(-4)}`)

    const identities = await appSql<Array<{ subjectHint: string; inactiveAt: Date | null }>>`
      select subject_hint as "subjectHint", inactive_at as "inactiveAt"
      from learner_external_identities
      where account_id = ${login.account.id} and provider = 'phone'
      order by active_at
    `
    expect(identities).toHaveLength(2)
    expect(identities[0]?.inactiveAt).toBeInstanceOf(Date)
    expect(identities[1]).toMatchObject({
      subjectHint: `尾号 ${secondPhone.slice(-4)}`,
      inactiveAt: null,
    })
  })

  it('serializes concurrent first binds so a second number cannot bypass reauthentication', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const suffix = String(Date.now()).slice(-8)
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'phone-race-app',
            providerSubject: `phone-race-${suffix}`,
          }
        },
      },
      wechatPhoneAdapter: {
        async resolvePhoneNumber(phoneCode) {
          return {
            e164PhoneNumber: phoneCode === 'phone-a' ? `+86132${suffix}` : `+86133${suffix}`,
          }
        },
      },
    })
    const login = await service.loginWithWechat('wechat-login-code')
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    track(login.account.id)
    const principal = await service.authenticateAccessToken(login.accessToken)

    const getActivePhoneDigest = repository.getActivePhoneDigest.bind(repository)
    let readCount = 0
    let releaseReads: (() => void) | undefined
    const bothReadsStarted = new Promise<void>((resolve) => {
      releaseReads = resolve
    })
    repository.getActivePhoneDigest = async (accountId) => {
      const digest = await getActivePhoneDigest(accountId)
      readCount += 1
      if (readCount === 2) releaseReads?.()
      await bothReadsStarted
      return digest
    }

    const results = await Promise.allSettled([
      service.bindWechatPhone({
        principal,
        phoneCode: 'phone-a',
        idempotencyKey: `phone-race-a-${randomUUID()}`,
      }),
      service.bindWechatPhone({
        principal,
        phoneCode: 'phone-b',
        idempotencyKey: `phone-race-b-${randomUUID()}`,
      }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'REAUTHENTICATION_REQUIRED' },
    })

    const [activeCount] = await appSql<Array<{ count: number }>>`
      select count(*)::integer as count
      from learner_external_identities
      where account_id = ${login.account.id} and provider = 'phone' and inactive_at is null
    `
    expect(activeCount?.count).toBe(1)
  })

  it('lists the latest device, first-touch source and learning recency filter', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'list-app',
            providerSubject: `list-${randomUUID()}`,
          }
        },
      },
    })
    const login = await service.loginWithWechat('list-code', 'login', undefined, undefined, {
      scene: 1047,
      channel: 'xhs-1221',
      shareToken: null,
    })
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    const accountId = track(login.account.id)
    const list = (activity?: 'active7d' | 'inactive30d' | 'never') =>
      service.listLearners({ query: accountId, activity }, adminActor())

    const [item] = (await list()).items
    expect(item?.acquisition).toEqual({
      scene: 1047,
      channel: 'xhs-1221',
      fromShareChallenge: false,
    })
    expect(item?.latestDevice?.lastUsedAt).toBeInstanceOf(Date)
    // No answered, revealed or skipped question yet.
    expect((await list('never')).items.map((row) => row.accountId)).toEqual([accountId])
    expect((await list('active7d')).items).toEqual([])
    expect((await list('inactive30d')).items).toEqual([])
  })

  it('counts only unexpired sessions and keeps learner events append-only for the app role', async () => {
    const repository = createIsolatedLearnerRepository(appSql)
    const service = learner.createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'session-app',
            providerSubject: `session-${randomUUID()}`,
          }
        },
      },
    })
    const login = await service.loginWithWechat('session-code')
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    const accountId = track(login.account.id)
    const before = await service.getLearnerDetail(accountId, adminActor())
    expect(before?.activeSessionCount).toBe(1)
    expect(before?.sessions[0]?.active).toBe(true)

    await appSql`
      update learner_access_tokens
      set expires_at = now() - interval '1 second'
      where session_id = ${login.sessionId}
    `
    const after = await service.getLearnerDetail(accountId, adminActor())
    expect(after?.activeSessionCount).toBe(0)
    expect(after?.sessions[0]).toMatchObject({ active: false, revokedAt: null })

    const [event] = await appSql<Array<{ id: string }>>`
      select id from learner_identity_events where account_id = ${accountId} limit 1
    `
    if (!event) throw new Error('Expected learner identity event')
    await expect(
      appSql`update learner_identity_events set action = 'mutated' where id = ${event.id}`,
    ).rejects.toMatchObject({ code: '55000' })
    await expect(
      appSql`delete from learner_identity_events where id = ${event.id}`,
    ).rejects.toMatchObject({ code: '55000' })
  })

  it('stores the login IP on the event and the resolved region on the session', async () => {
    const service = learner.createLearnerIdentityService({
      repository: createIsolatedLearnerRepository(appSql),
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'network-app',
            providerSubject: `network-${randomUUID()}`,
          }
        },
      },
      async ipRegionResolver() {
        return { country: '中国', province: '北京市', city: '北京市' }
      },
    })
    const login = await service.loginWithWechat('network-code', 'login', undefined, '2409:8a00::1')
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    const detail = await service.getLearnerDetail(track(login.account.id), adminActor())

    expect(detail?.sessions[0]?.networkRegion).toEqual({
      country: '中国',
      province: '北京市',
      city: '北京市',
    })
    expect(
      detail?.events.find((event) => event.action === 'learner.auth.wechat_login_succeeded'),
    ).toMatchObject({ ipAddress: '2409:8a00::1' })
  })

  it('finalizes closure atomically, releases identity, and prunes only due records', async () => {
    let currentTime = new Date('2026-09-12T08:00:00.000Z')
    const providerSubject = `closure-${randomUUID()}`
    const repository = createIsolatedLearnerRepository(appSql)
    const baseDependencies = {
      repository,
      subjectDigestKey,
      now: () => currentTime,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat' as const, providerAppId: 'closure-app', providerSubject }
        },
      },
    }
    const service = learner.createLearnerIdentityService({
      ...baseDependencies,
      closureParticipants: [
        {
          key: 'learning-facts',
          async finalize() {},
        },
      ],
    })
    const login = await service.loginWithWechat('closure-login-code')
    if (login.purpose !== 'login') throw new Error('Expected WeChat login result')
    const closedAccountId = track(login.account.id)
    const reauth = await service.loginWithWechat('fresh-closure-code', 'accountClosure')
    const alternateReauth = await service.loginWithWechat(
      'alternate-fresh-closure-code',
      'accountClosure',
    )
    if (reauth.purpose !== 'accountClosure' || alternateReauth.purpose !== 'accountClosure') {
      throw new Error('Expected closure reauth result')
    }
    const closureInput = {
      closureReauthToken: reauth.closureReauthToken,
      confirmed: true as const,
      idempotencyKey: `closure-${randomUUID()}`,
    }
    const closure = await service.initiateClosure(closureInput)
    await expect(service.initiateClosure(closureInput)).resolves.toEqual(closure)
    await expect(
      service.initiateClosure({
        ...closureInput,
        closureReauthToken: alternateReauth.closureReauthToken,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    currentTime = new Date(currentTime.getTime() + 7 * 24 * 60 * 60_000)
    await expect(service.finalizeDueClosures()).resolves.toEqual({ completed: 1, deferred: 0 })

    const [closed] = await appSql<Array<{ status: string; lastAuthenticatedAt: Date | null }>>`
      select status, last_authenticated_at as "lastAuthenticatedAt"
      from learner_accounts
      where id = ${closedAccountId}
    `
    expect(closed).toEqual({ status: 'closed', lastAuthenticatedAt: null })
    const [remaining] = await appSql<
      Array<{ identities: number; profiles: number; events: number }>
    >`
      select
        (select count(*)::int from learner_external_identities where account_id = ${closedAccountId}) as identities,
        (select count(*)::int from learner_profiles where account_id = ${closedAccountId}) as profiles,
        (select count(*)::int from learner_identity_events where account_id = ${closedAccountId}) as events
    `
    expect(remaining).toEqual({ identities: 0, profiles: 0, events: 0 })

    const replacement = await service.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'closure-app',
      providerSubject,
    })
    track(replacement.account.id)
    expect(replacement.created).toBe(true)
    expect(replacement.account.id).not.toBe(closedAccountId)

    const eventAt = new Date('2026-01-01T00:00:00.000Z')
    await repository.appendLearnerEvent({
      accountId: replacement.account.id,
      actor: 'system',
      action: 'learner.integration.expired_event',
      occurredAt: eventAt,
      retainUntil: eventAt,
    })
    await repository.appendLearnerEvent({
      accountId: replacement.account.id,
      actor: 'system',
      action: 'learner.integration.retained_event',
      occurredAt: currentTime,
      retainUntil: new Date(currentTime.getTime() + 60_000),
    })
    await expect(service.pruneExpiredLearnerIdentityRecords(currentTime)).resolves.toBeGreaterThan(
      0,
    )
    const retained = await appSql<Array<{ action: string }>>`
      select action
      from learner_identity_events
      where account_id = ${replacement.account.id}
        and action like 'learner.integration.%'
      order by action
    `
    expect(retained).toEqual([{ action: 'learner.integration.retained_event' }])
  })
})
