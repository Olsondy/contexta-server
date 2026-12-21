import { hasAdminPermission } from '@/modules/auth/roles'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type {
  LearnerAccount,
  LearnerAccountCapability,
  LearnerActivitySummaryReader,
  LearnerAdminActor,
  LearnerIdentityService,
  QqLoginCredentialResult,
  QqRefreshResult,
  ResolveProviderAccountInput,
  ResolveProviderAccountResult,
} from '@/modules/learner-identity/contracts'
import {
  createOpaqueCredential,
  deriveRotatedCredential,
  digestClientCredential,
} from '@/modules/learner-identity/credentials'
import { assertLearnerCapability, LearnerIdentityError } from '@/modules/learner-identity/domain'
import type { IpRegionResolver } from '@/modules/learner-identity/ip-region-resolver'
import type { NetworkRegion } from '@/modules/learner-identity/network-region'
import { normalizeLearnerNickname } from '@/modules/learner-identity/nickname'
import { isValidPkceChallenge, verifyPkceS256 } from '@/modules/learner-identity/oauth'
import {
  digestPhoneNumber,
  encryptPhoneNumber,
  normalizeE164PhoneNumber,
  phoneNumberHint,
} from '@/modules/learner-identity/phone-protection'
import { createLearnerProfileSeed } from '@/modules/learner-identity/profile'
import type {
  QqIdentityAdapter,
  WechatIdentityAdapter,
  WechatPhoneAdapter,
} from '@/modules/learner-identity/provider-adapters'
import { LearnerProviderError } from '@/modules/learner-identity/provider-adapters'
import type { LearnerAccountRepository } from '@/modules/learner-identity/repository'
import { digestProviderSubject } from '@/modules/learner-identity/subject-digest'

type LearnerIdentityServiceDependencies = {
  repository: LearnerAccountRepository
  subjectDigestKey: string
  credentialKey?: string
  wechatAdapter?: WechatIdentityAdapter
  qqAdapter?: QqIdentityAdapter
  wechatPhoneAdapter?: WechatPhoneAdapter
  now?: () => Date
  secureRandomIndex?: (upperExclusive: number) => number
  createOpaqueCredential?: () => string
  activitySummaryReader?: LearnerActivitySummaryReader
  closureParticipants?: readonly ClosureParticipant[]
  ipRegionResolver?: IpRegionResolver
}

const wechatAccessLifetimeMs = 7 * 24 * 60 * 60_000
const qqAccessLifetimeMs = 15 * 60_000
const oauthTransactionLifetimeMs = 10 * 60_000
const handoffLifetimeMs = 60_000
const closureReauthLifetimeMs = 10 * 60_000
const refreshIdleLifetimeMs = 30 * 24 * 60 * 60_000
const refreshAbsoluteLifetimeMs = 180 * 24 * 60 * 60_000
const refreshConcurrencyGraceMs = 10_000
const closureWaitingPeriodMs = 7 * 24 * 60 * 60_000
const closureRetryDelayMs = 60_000

export function assertLearnerAdminPermission(
  actor: LearnerAdminActor,
  permission: 'read' | 'manage',
): void {
  if (!hasAdminPermission(actor.role, { learner: [permission] })) {
    throw new LearnerIdentityError('当前角色无权管理学习者', 'INSUFFICIENT_PERMISSION')
  }
}

export function normalizeAdminReason(reason: string): string {
  const normalized = reason.trim()
  if (!normalized || normalized.length > 300 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(normalized)) {
    throw new LearnerIdentityError('请输入不超过 300 字的内部原因', 'INVALID_INPUT')
  }
  return normalized
}

export const learnerRecordRetentionMs = 180 * 24 * 60 * 60_000
export const clientIdempotencyLifetimeMs = 7 * 24 * 60 * 60_000

function normalizeProviderInput(input: ResolveProviderAccountInput): ResolveProviderAccountInput {
  const providerAppId = input.providerAppId.trim()
  const providerSubject = input.providerSubject
  if (
    !providerAppId ||
    providerAppId.length > 128 ||
    !providerSubject.trim() ||
    providerSubject.length > 512
  ) {
    throw new LearnerIdentityError('外部身份信息无效', 'INVALID_INPUT')
  }
  return { ...input, providerAppId, providerSubject }
}

export function createLearnerIdentityService(
  dependencies: LearnerIdentityServiceDependencies,
): LearnerIdentityService {
  const now = dependencies.now ?? (() => new Date())
  const credentialKey = dependencies.credentialKey ?? dependencies.subjectDigestKey
  const newCredential = dependencies.createOpaqueCredential ?? createOpaqueCredential

  async function resolveProviderAccount(
    rawInput: ResolveProviderAccountInput,
  ): Promise<ResolveProviderAccountResult> {
    const input = normalizeProviderInput(rawInput)
    const providerSubjectDigest = digestProviderSubject(input, dependencies.subjectDigestKey)
    return dependencies.repository.resolveOrCreateProviderAccount({
      provider: input.provider,
      providerAppId: input.providerAppId,
      providerSubjectDigest,
      profileSeed: createLearnerProfileSeed(dependencies.secureRandomIndex),
      authenticatedAt: now(),
      acquisition: rawInput.acquisition ?? null,
    })
  }

  async function getAccount(accountId: string): Promise<LearnerAccount | null> {
    return dependencies.repository.findAccount(accountId)
  }

  async function requireCapability(
    accountId: string,
    capability: LearnerAccountCapability,
  ): Promise<LearnerAccount> {
    const account = await getAccount(accountId)
    if (!account) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
    assertLearnerCapability(account, capability)
    return account
  }

  async function requireFreshPrincipal(principal: {
    account: LearnerAccount
    session: { accountId: string; securityVersion: number; revokedAt: Date | null }
  }): Promise<LearnerAccount> {
    if (
      principal.session.accountId !== principal.account.id ||
      principal.session.revokedAt ||
      principal.session.securityVersion !== principal.account.securityVersion
    ) {
      throw new LearnerIdentityError('访问凭证无效', 'AUTHENTICATION_FAILED')
    }
    const account = await requireCapability(principal.account.id, 'ordinaryAccess')
    if (account.securityVersion !== principal.session.securityVersion) {
      throw new LearnerIdentityError('访问凭证无效', 'AUTHENTICATION_FAILED')
    }
    return account
  }

  async function readProfile(account: LearnerAccount) {
    if (!account.nickname || !account.avatarPresetId) {
      throw new LearnerIdentityError('学习者资料不可用', 'ACCOUNT_RESTRICTED')
    }
    const identity = await dependencies.repository.getIdentitySummary(account.id)
    return {
      accountId: account.id,
      nickname: account.nickname,
      avatarPresetId: account.avatarPresetId,
      customAvatarId: account.customAvatarId,
      loginProviders: identity.loginProviders,
      maskedPhone: identity.maskedPhone,
    }
  }

  async function issueClosureAction(
    account: LearnerAccount,
    channel: 'wechat' | 'qq',
    ipAddress?: string | null,
  ) {
    const request = await dependencies.repository.findActiveClosureRequest(account.id)
    const createdAt = now()
    if (request?.status !== 'pending' || request.scheduledFor.getTime() <= createdAt.getTime()) {
      throw new LearnerIdentityError('账户关闭流程当前不可恢复', 'CLOSURE_INVALID')
    }
    const closureActionToken = newCredential()
    const expiresAt = new Date(createdAt.getTime() + closureReauthLifetimeMs)
    await dependencies.repository.createActionToken({
      accountId: account.id,
      purpose: 'closureCancel',
      closureRequestId: request.id,
      channel,
      tokenDigest: digestClientCredential(closureActionToken, credentialKey),
      expiresAt,
      createdAt,
      event: {
        accountId: account.id,
        actor: 'learner',
        action: 'learner.closure.action_credential_issued',
        ipAddress,
        occurredAt: createdAt,
        retainUntil: retainUntil(createdAt),
      },
    })
    return {
      purpose: 'closureAction' as const,
      account,
      closureRequestId: request.id,
      scheduledCloseAt: request.scheduledFor,
      closureActionToken,
      expiresAt,
    }
  }

  async function issueClosureReauth(account: LearnerAccount, ipAddress?: string | null) {
    assertLearnerCapability(account, 'closureReauth')
    const createdAt = now()
    const closureReauthToken = newCredential()
    const expiresAt = new Date(createdAt.getTime() + closureReauthLifetimeMs)
    await dependencies.repository.createActionToken({
      accountId: account.id,
      purpose: 'closureReauth',
      tokenDigest: digestClientCredential(closureReauthToken, credentialKey),
      expiresAt,
      createdAt,
      event: {
        accountId: account.id,
        actor: 'learner',
        action: 'learner.closure.reauthentication_succeeded',
        ipAddress,
        occurredAt: createdAt,
        retainUntil: retainUntil(createdAt),
      },
    })
    return { purpose: 'accountClosure' as const, account, closureReauthToken, expiresAt }
  }

  function retainUntil(occurredAt: Date): Date {
    return new Date(occurredAt.getTime() + learnerRecordRetentionMs)
  }

  async function resolveNetworkRegion(ipAddress?: string | null): Promise<NetworkRegion | null> {
    if (!ipAddress || !dependencies.ipRegionResolver) return null
    try {
      return await dependencies.ipRegionResolver(ipAddress)
    } catch {
      return null
    }
  }

  async function recordFailureEvent(input: {
    accountId: string | null
    action: string
    occurredAt?: Date
    requestId?: string
    ipAddress?: string | null
  }): Promise<void> {
    const occurredAt = input.occurredAt ?? now()
    try {
      await dependencies.repository.appendLearnerEvent({
        accountId: input.accountId,
        actor: 'system',
        action: input.action,
        requestId: input.requestId,
        ipAddress: input.ipAddress,
        occurredAt,
        retainUntil: retainUntil(occurredAt),
      })
    } catch {
      // Preserve the primary authentication failure when audit storage is unavailable.
    }
  }

  async function issueQqLogin(
    account: LearnerAccount,
    ipAddress?: string | null,
  ): Promise<QqLoginCredentialResult> {
    if (account.status !== 'active') {
      await recordFailureEvent({
        accountId: account.id,
        action: 'learner.auth.qq_account_restricted',
        ipAddress,
      })
    }
    assertLearnerCapability(account, 'ordinaryAccess')
    const issuedAt = now()
    const accessToken = newCredential()
    const refreshToken = newCredential()
    const accessTokenExpiresAt = new Date(issuedAt.getTime() + qqAccessLifetimeMs)
    const refreshIdleExpiresAt = new Date(issuedAt.getTime() + refreshIdleLifetimeMs)
    const refreshAbsoluteExpiresAt = new Date(issuedAt.getTime() + refreshAbsoluteLifetimeMs)
    const session = await dependencies.repository.createClientSession({
      account,
      channel: 'qq',
      networkRegion: await resolveNetworkRegion(ipAddress),
      accessTokenDigest: digestClientCredential(accessToken, credentialKey),
      accessTokenExpiresAt,
      issuedAt,
      event: {
        accountId: account.id,
        actor: 'learner',
        action: 'learner.auth.qq_login_succeeded',
        ipAddress,
        occurredAt: issuedAt,
        retainUntil: retainUntil(issuedAt),
      },
      refresh: {
        tokenDigest: digestClientCredential(refreshToken, credentialKey),
        idleExpiresAt: refreshIdleExpiresAt,
        absoluteExpiresAt: refreshAbsoluteExpiresAt,
      },
    })
    return {
      purpose: 'login',
      account,
      accessToken,
      accessTokenExpiresAt,
      sessionId: session.id,
      refreshToken,
      refreshIdleExpiresAt,
      refreshAbsoluteExpiresAt,
    }
  }

  async function refreshQqSession(
    refreshToken: string,
    allowConcurrentRetry: boolean,
    ipAddress?: string | null,
  ): Promise<QqRefreshResult> {
    if (!refreshToken || refreshToken.length > 512) {
      throw new LearnerIdentityError('刷新凭证无效', 'AUTHENTICATION_FAILED')
    }
    const refreshedAt = now()
    const refreshTokenDigest = digestClientCredential(refreshToken, credentialKey)
    const stored = await dependencies.repository.findRefreshCredential(refreshTokenDigest)
    if (stored?.session.channel !== 'qq' || stored.session.revokedAt) {
      throw new LearnerIdentityError('刷新凭证无效', 'AUTHENTICATION_FAILED')
    }
    if (stored.session.securityVersion !== stored.account.securityVersion) {
      await dependencies.repository.revokeClientSession(
        stored.session.id,
        refreshedAt,
        'security_version_changed',
        {
          accountId: stored.account.id,
          actor: 'system',
          action: 'learner.session.security_version_rejected',
          ipAddress,
          occurredAt: refreshedAt,
          retainUntil: retainUntil(refreshedAt),
        },
      )
      throw new LearnerIdentityError('刷新凭证无效', 'AUTHENTICATION_FAILED')
    }
    if (stored.account.status !== 'active') {
      await recordFailureEvent({
        accountId: stored.account.id,
        action: 'learner.session.refresh_account_restricted',
        ipAddress,
        occurredAt: refreshedAt,
      })
    }
    assertLearnerCapability(stored.account, 'ordinaryAccess')
    if (
      stored.refreshIdleExpiresAt.getTime() <= refreshedAt.getTime() ||
      stored.refreshAbsoluteExpiresAt.getTime() <= refreshedAt.getTime()
    ) {
      await dependencies.repository.revokeClientSession(
        stored.session.id,
        refreshedAt,
        'refresh_expired',
        {
          accountId: stored.account.id,
          actor: 'system',
          action: 'learner.session.refresh_expired',
          ipAddress,
          occurredAt: refreshedAt,
          retainUntil: retainUntil(refreshedAt),
        },
      )
      throw new LearnerIdentityError('刷新凭证已过期，请重新认证', 'SESSION_EXPIRED')
    }

    if (stored.source === 'history') {
      if (
        !stored.graceExpiresAt ||
        stored.graceExpiresAt.getTime() < refreshedAt.getTime() ||
        !stored.replacementRotation
      ) {
        await dependencies.repository.revokeClientSession(
          stored.session.id,
          refreshedAt,
          'refresh_replayed',
          {
            accountId: stored.account.id,
            actor: 'system',
            action: 'learner.session.refresh_replayed',
            ipAddress,
            occurredAt: refreshedAt,
            retainUntil: retainUntil(refreshedAt),
          },
        )
        throw new LearnerIdentityError('刷新凭证已被重复使用', 'REFRESH_TOKEN_REUSED')
      }
      const replacementRefreshToken = deriveRotatedCredential(
        {
          sourceCredential: refreshToken,
          sessionId: stored.session.id,
          rotation: stored.replacementRotation,
          kind: 'refresh',
        },
        credentialKey,
      )
      const accessToken = deriveRotatedCredential(
        {
          sourceCredential: refreshToken,
          sessionId: stored.session.id,
          rotation: stored.replacementRotation,
          kind: 'access',
        },
        credentialKey,
      )
      const access = await dependencies.repository.findAccessSessionByDigest(
        digestClientCredential(accessToken, credentialKey),
      )
      if (!access || access.session.id !== stored.session.id) {
        throw new LearnerIdentityError('刷新凭证无效', 'AUTHENTICATION_FAILED')
      }
      return {
        account: stored.account,
        accessToken,
        accessTokenExpiresAt: access.accessTokenExpiresAt,
        sessionId: stored.session.id,
        refreshToken: replacementRefreshToken,
        refreshIdleExpiresAt: stored.refreshIdleExpiresAt,
        refreshAbsoluteExpiresAt: stored.refreshAbsoluteExpiresAt,
      }
    }

    const nextRotation = stored.refreshRotation + 1
    const nextRefreshToken = deriveRotatedCredential(
      {
        sourceCredential: refreshToken,
        sessionId: stored.session.id,
        rotation: nextRotation,
        kind: 'refresh',
      },
      credentialKey,
    )
    const accessToken = deriveRotatedCredential(
      {
        sourceCredential: refreshToken,
        sessionId: stored.session.id,
        rotation: nextRotation,
        kind: 'access',
      },
      credentialKey,
    )
    const accessTokenExpiresAt = new Date(refreshedAt.getTime() + qqAccessLifetimeMs)
    const nextIdleExpiresAt = new Date(
      Math.min(
        refreshedAt.getTime() + refreshIdleLifetimeMs,
        stored.refreshAbsoluteExpiresAt.getTime(),
      ),
    )
    const rotated = await dependencies.repository.rotateRefreshSession({
      sessionId: stored.session.id,
      expectedCurrentDigest: refreshTokenDigest,
      nextRefreshTokenDigest: digestClientCredential(nextRefreshToken, credentialKey),
      nextRotation,
      nextIdleExpiresAt,
      accessTokenDigest: digestClientCredential(accessToken, credentialKey),
      accessTokenExpiresAt,
      rotatedAt: refreshedAt,
      graceExpiresAt: new Date(refreshedAt.getTime() + refreshConcurrencyGraceMs),
      event: {
        accountId: stored.account.id,
        actor: 'learner',
        action: 'learner.session.refreshed',
        ipAddress,
        occurredAt: refreshedAt,
        retainUntil: retainUntil(refreshedAt),
      },
    })
    if (!rotated) {
      if (!allowConcurrentRetry) {
        throw new LearnerIdentityError('刷新凭证无效', 'AUTHENTICATION_FAILED')
      }
      return refreshQqSession(refreshToken, false, ipAddress)
    }
    return {
      account: stored.account,
      accessToken,
      accessTokenExpiresAt,
      sessionId: stored.session.id,
      refreshToken: nextRefreshToken,
      refreshIdleExpiresAt: nextIdleExpiresAt,
      refreshAbsoluteExpiresAt: stored.refreshAbsoluteExpiresAt,
    }
  }

  return {
    resolveProviderAccount,

    getAccount,

    requireCapability,

    async loginWithWechat(
      authorizationCode,
      purpose: 'login' | 'accountClosure' = 'login',
      client,
      ipAddress,
      acquisition,
    ) {
      if (!authorizationCode.trim() || authorizationCode.length > 512) {
        throw new LearnerIdentityError('身份认证失败', 'AUTHENTICATION_FAILED')
      }
      if (!dependencies.wechatAdapter) throw new LearnerProviderError('UNAVAILABLE')

      let providerIdentity: Awaited<ReturnType<WechatIdentityAdapter['resolveIdentity']>>
      try {
        providerIdentity = await dependencies.wechatAdapter.resolveIdentity(authorizationCode)
      } catch (error) {
        await recordFailureEvent({
          accountId: null,
          action: 'learner.auth.wechat_provider_failed',
          ipAddress,
        })
        if (error instanceof LearnerProviderError && error.code !== 'REJECTED') throw error
        throw new LearnerIdentityError('身份认证失败', 'AUTHENTICATION_FAILED')
      }

      const resolved =
        purpose === 'accountClosure'
          ? {
              account: await dependencies.repository.findProviderAccount({
                provider: 'wechat',
                providerAppId: providerIdentity.providerAppId,
                providerSubjectDigest: digestProviderSubject(
                  providerIdentity,
                  dependencies.subjectDigestKey,
                ),
              }),
              created: false,
            }
          : await resolveProviderAccount({ ...providerIdentity, acquisition })
      const account = resolved.account
      if (!account) {
        throw new LearnerIdentityError('身份认证失败', 'AUTHENTICATION_FAILED')
      }
      if (account.status === 'closurePending') {
        return issueClosureAction(account, 'wechat', ipAddress)
      }
      if (purpose === 'accountClosure') {
        return issueClosureReauth(account, ipAddress)
      }
      if (account.status !== 'active') {
        await recordFailureEvent({
          accountId: account.id,
          action: 'learner.auth.wechat_account_restricted',
          ipAddress,
        })
      }
      assertLearnerCapability(account, 'ordinaryAccess')
      const issuedAt = now()
      const accessToken = newCredential()
      const accessTokenExpiresAt = new Date(issuedAt.getTime() + wechatAccessLifetimeMs)
      const session = await dependencies.repository.createClientSession({
        account,
        channel: 'wechat',
        accessTokenDigest: digestClientCredential(accessToken, credentialKey),
        accessTokenExpiresAt,
        issuedAt,
        client,
        networkRegion: await resolveNetworkRegion(ipAddress),
        event: {
          accountId: account.id,
          actor: 'learner',
          action: 'learner.auth.wechat_login_succeeded',
          ipAddress,
          occurredAt: issuedAt,
          retainUntil: retainUntil(issuedAt),
        },
      })
      return {
        ...resolved,
        account,
        purpose: 'login' as const,
        accessToken,
        accessTokenExpiresAt,
        sessionId: session.id,
      }
    },

    async authenticateAccessToken(accessToken) {
      if (!accessToken || accessToken.length > 512) {
        throw new LearnerIdentityError('访问凭证无效', 'AUTHENTICATION_FAILED')
      }
      const tokenDigest = digestClientCredential(accessToken, credentialKey)
      const stored = await dependencies.repository.findAccessSessionByDigest(tokenDigest)
      if (!stored || stored.session.revokedAt || stored.accessTokenRevokedAt) {
        throw new LearnerIdentityError('访问凭证无效', 'AUTHENTICATION_FAILED')
      }
      const authenticatedAt = now()
      if (stored.accessTokenExpiresAt.getTime() <= authenticatedAt.getTime()) {
        await recordFailureEvent({
          accountId: stored.account.id,
          action: 'learner.session.access_expired',
          occurredAt: authenticatedAt,
        })
        throw new LearnerIdentityError('访问凭证已过期，请重新认证', 'SESSION_EXPIRED')
      }
      if (stored.session.securityVersion !== stored.account.securityVersion) {
        await recordFailureEvent({
          accountId: stored.account.id,
          action: 'learner.session.security_version_rejected',
          occurredAt: authenticatedAt,
        })
        throw new LearnerIdentityError('访问凭证无效', 'AUTHENTICATION_FAILED')
      }
      assertLearnerCapability(stored.account, 'ordinaryAccess')
      await dependencies.repository.touchAccessSession(
        stored.session.id,
        tokenDigest,
        authenticatedAt,
      )
      return { account: stored.account, session: stored.session }
    },

    async revokeCurrentSession(principal) {
      const revokedAt = now()
      await dependencies.repository.revokeClientSession(
        principal.session.id,
        revokedAt,
        'learner_logout',
        {
          accountId: principal.account.id,
          actor: 'learner',
          action: 'learner.session.logged_out',
          occurredAt: revokedAt,
          retainUntil: retainUntil(revokedAt),
        },
      )
    },

    async revokeSessionByRefreshToken(refreshToken) {
      if (!refreshToken || refreshToken.length > 512) return
      const stored = await dependencies.repository.findRefreshCredential(
        digestClientCredential(refreshToken, credentialKey),
      )
      if (!stored || stored.session.revokedAt) return
      const revokedAt = now()
      await dependencies.repository.revokeClientSession(
        stored.session.id,
        revokedAt,
        'learner_logout',
        {
          accountId: stored.account.id,
          actor: 'learner',
          action: 'learner.session.logged_out',
          occurredAt: revokedAt,
          retainUntil: retainUntil(revokedAt),
        },
      )
    },

    async beginQqOAuth(input) {
      if (
        !isValidPkceChallenge(input.codeChallenge) ||
        !input.callbackContext.trim() ||
        input.callbackContext.length > 512
      ) {
        throw new LearnerIdentityError('OAuth 请求无效', 'INVALID_INPUT')
      }
      const createdAt = now()
      const state = newCredential()
      const expiresAt = new Date(createdAt.getTime() + oauthTransactionLifetimeMs)
      await dependencies.repository.createOAuthTransaction({
        purpose: input.purpose,
        accountId: null,
        stateDigest: digestClientCredential(state, credentialKey),
        codeChallenge: input.codeChallenge,
        callbackContext: input.callbackContext,
        expiresAt,
        createdAt,
      })
      return { state, expiresAt }
    },

    async completeQqOAuthCallback(input) {
      if (!input.state || !input.authorizationCode) {
        throw new LearnerIdentityError('OAuth 回调无效', 'OAUTH_STATE_INVALID')
      }
      if (!dependencies.qqAdapter) throw new LearnerProviderError('UNAVAILABLE')
      const completedAt = now()
      const transaction = await dependencies.repository.claimOAuthTransaction({
        stateDigest: digestClientCredential(input.state, credentialKey),
        callbackContext: input.callbackContext,
        claimedAt: completedAt,
      })
      if (transaction.status === 'invalid') {
        throw new LearnerIdentityError('OAuth state 无效', 'OAUTH_STATE_INVALID')
      }
      if (transaction.status === 'expired') {
        throw new LearnerIdentityError('OAuth 请求已过期', 'OAUTH_TRANSACTION_EXPIRED')
      }
      if (transaction.status === 'replayed') {
        throw new LearnerIdentityError('OAuth 回调已处理', 'OAUTH_CALLBACK_REPLAYED')
      }
      const claimedTransaction = transaction.transaction

      let providerIdentity: Awaited<ReturnType<QqIdentityAdapter['resolveIdentity']>>
      try {
        providerIdentity = await dependencies.qqAdapter.resolveIdentity({
          authorizationCode: input.authorizationCode,
          callbackContext: input.callbackContext,
        })
      } catch (error) {
        await recordFailureEvent({
          accountId: claimedTransaction.accountId,
          action: 'learner.auth.qq_provider_failed',
          occurredAt: completedAt,
        })
        if (error instanceof LearnerProviderError && error.code !== 'REJECTED') throw error
        throw new LearnerIdentityError('身份认证失败', 'AUTHENTICATION_FAILED')
      }

      const providerSubjectDigest = digestProviderSubject(
        providerIdentity,
        dependencies.subjectDigestKey,
      )
      const account =
        claimedTransaction.purpose === 'login'
          ? (await resolveProviderAccount(providerIdentity)).account
          : await dependencies.repository.findProviderAccount({
              provider: 'qq',
              providerAppId: providerIdentity.providerAppId,
              providerSubjectDigest,
            })
      if (
        !account ||
        (claimedTransaction.accountId && account.id !== claimedTransaction.accountId)
      ) {
        await recordFailureEvent({
          accountId: claimedTransaction.accountId,
          action: 'learner.auth.qq_identity_mismatch',
          occurredAt: completedAt,
        })
        throw new LearnerIdentityError('身份认证失败', 'AUTHENTICATION_FAILED')
      }
      if (claimedTransaction.purpose === 'accountClosure') {
        assertLearnerCapability(account, 'closureReauth')
      }
      const handoffCode = newCredential()
      const expiresAt = new Date(completedAt.getTime() + handoffLifetimeMs)
      await dependencies.repository.completeOAuthTransaction({
        transactionId: claimedTransaction.id,
        accountId: account.id,
        handoffCodeDigest: digestClientCredential(handoffCode, credentialKey),
        handoffExpiresAt: expiresAt,
        completedAt,
      })
      return { handoffCode, expiresAt }
    },

    async exchangeQqHandoff(handoffCode, codeVerifier, ipAddress) {
      const exchangedAt = now()
      const handoff = await dependencies.repository.consumeHandoffCode(
        digestClientCredential(handoffCode, credentialKey),
        exchangedAt,
      )
      if (handoff.status === 'invalid') {
        throw new LearnerIdentityError('交接凭证无效', 'HANDOFF_INVALID')
      }
      if (handoff.status === 'expired') {
        throw new LearnerIdentityError('交接凭证已过期', 'HANDOFF_EXPIRED')
      }
      if (handoff.status === 'replayed') {
        throw new LearnerIdentityError('交接凭证已使用', 'HANDOFF_REPLAYED')
      }
      const consumedHandoff = handoff.handoff
      if (!verifyPkceS256(codeVerifier, consumedHandoff.codeChallenge)) {
        await recordFailureEvent({
          accountId: consumedHandoff.accountId,
          action: 'learner.auth.qq_handoff_proof_failed',
          ipAddress,
          occurredAt: exchangedAt,
        })
        throw new LearnerIdentityError('交接凭证无效或已过期', 'HANDOFF_INVALID')
      }
      const account = await getAccount(consumedHandoff.accountId ?? '')
      if (!account) throw new LearnerIdentityError('交接凭证无效', 'HANDOFF_INVALID')
      if (consumedHandoff.purpose === 'login') {
        return account.status === 'closurePending'
          ? issueClosureAction(account, 'qq', ipAddress)
          : issueQqLogin(account, ipAddress)
      }

      return issueClosureReauth(account, ipAddress)
    },

    async refreshQqSession(refreshToken, ipAddress) {
      return refreshQqSession(refreshToken, true, ipAddress)
    },

    async getProfile(principal) {
      return readProfile(await requireFreshPrincipal(principal))
    },

    async updateNickname(input) {
      const account = await requireFreshPrincipal(input.principal)
      const nickname = normalizeLearnerNickname(input.nickname)
      if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 160) {
        throw new LearnerIdentityError('幂等键无效', 'INVALID_INPUT')
      }
      const updatedAt = now()
      const result = await dependencies.repository.updateNickname({
        accountId: account.id,
        nickname,
        idempotencyKeyDigest: digestClientCredential(
          `nickname-key\0${input.idempotencyKey}`,
          credentialKey,
        ),
        requestDigest: digestClientCredential(`nickname-value\0${nickname}`, credentialKey),
        expiresAt: retainUntil(updatedAt),
        updatedAt,
        event: {
          accountId: account.id,
          actor: 'learner',
          action: 'learner.profile.nickname_updated',
          sessionId: input.principal.session.id,
          requestId: input.requestId,
          occurredAt: updatedAt,
          retainUntil: retainUntil(updatedAt),
        },
      })
      if (result === 'conflict') {
        throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
      }
      const refreshedAccount = await getAccount(account.id)
      if (!refreshedAccount) {
        throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
      }
      return readProfile(refreshedAccount)
    },

    async bindWechatPhone(input) {
      const account = await requireFreshPrincipal(input.principal)
      if (input.principal.session.channel !== 'wechat') {
        await recordFailureEvent({
          accountId: account.id,
          action: 'learner.phone.binding_not_available',
          requestId: input.requestId,
        })
        throw new LearnerIdentityError('手机号验证失败', 'AUTHENTICATION_FAILED')
      }
      if (!dependencies.wechatPhoneAdapter) throw new LearnerProviderError('UNAVAILABLE')
      if (
        !input.phoneCode.trim() ||
        input.phoneCode.length > 512 ||
        !input.idempotencyKey.trim() ||
        input.idempotencyKey.length > 160
      ) {
        throw new LearnerIdentityError('手机号验证失败', 'AUTHENTICATION_FAILED')
      }
      const idempotencyKeyDigest = digestClientCredential(
        `phone-key\0${input.idempotencyKey}`,
        credentialKey,
      )
      const commandRequestDigest = digestClientCredential(
        `phone-request\0${input.phoneCode}\0${input.loginCode ?? ''}`,
        credentialKey,
      )
      const replay = await dependencies.repository.getIdempotencyRecord({
        accountId: account.id,
        operation: 'profile.phone.wechat.put',
        keyDigest: idempotencyKeyDigest,
      })
      const requestedAt = now()
      if (replay && replay.expiresAt.getTime() > requestedAt.getTime()) {
        if (replay.requestDigest !== commandRequestDigest) {
          throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
        }
        const current = await getAccount(account.id)
        if (!current) throw new TypeError('Idempotent phone binding account is missing')
        return readProfile(current)
      }
      let phoneResult: Awaited<ReturnType<WechatPhoneAdapter['resolvePhoneNumber']>>
      try {
        phoneResult = await dependencies.wechatPhoneAdapter.resolvePhoneNumber(input.phoneCode)
      } catch (error) {
        await recordFailureEvent({
          accountId: account.id,
          action: 'learner.phone.wechat_provider_failed',
          requestId: input.requestId,
        })
        if (error instanceof LearnerProviderError && error.code !== 'REJECTED') throw error
        throw new LearnerIdentityError('手机号验证失败', 'AUTHENTICATION_FAILED')
      }
      let phoneNumber: string
      try {
        phoneNumber = normalizeE164PhoneNumber(phoneResult.e164PhoneNumber)
      } catch {
        await recordFailureEvent({
          accountId: account.id,
          action: 'learner.phone.provider_response_invalid',
          requestId: input.requestId,
        })
        throw new LearnerIdentityError('手机号验证失败', 'AUTHENTICATION_FAILED')
      }
      const phoneDigest = digestPhoneNumber(phoneNumber, dependencies.subjectDigestKey)
      const currentPhoneDigest = await dependencies.repository.getActivePhoneDigest(account.id)
      if (currentPhoneDigest && currentPhoneDigest !== phoneDigest) {
        if (
          !input.loginCode?.trim() ||
          input.loginCode.length > 512 ||
          !dependencies.wechatAdapter
        ) {
          throw new LearnerIdentityError('更换手机号需要重新认证', 'REAUTHENTICATION_REQUIRED')
        }
        try {
          const identity = await dependencies.wechatAdapter.resolveIdentity(input.loginCode)
          const reauthenticated = await dependencies.repository.findProviderAccount({
            provider: 'wechat',
            providerAppId: identity.providerAppId,
            providerSubjectDigest: digestProviderSubject(identity, dependencies.subjectDigestKey),
          })
          if (reauthenticated?.id !== account.id) {
            throw new LearnerIdentityError('微信重新认证失败', 'AUTHENTICATION_FAILED')
          }
        } catch (error) {
          await recordFailureEvent({
            accountId: account.id,
            action: 'learner.phone.reauthentication_failed',
            requestId: input.requestId,
          })
          if (error instanceof LearnerIdentityError) throw error
          throw new LearnerIdentityError('微信重新认证失败', 'AUTHENTICATION_FAILED')
        }
      }
      const changedAt = requestedAt
      const profile = {
        ...(await readProfile(account)),
        maskedPhone: phoneNumberHint(phoneNumber),
      }
      const result = await dependencies.repository.bindPhoneIdentity({
        accountId: account.id,
        phoneDigest,
        authorizedPreviousPhoneDigest: currentPhoneDigest,
        protectedPhone: encryptPhoneNumber(phoneNumber, dependencies.subjectDigestKey),
        subjectHint: profile.maskedPhone,
        idempotencyKeyDigest,
        requestDigest: commandRequestDigest,
        response: profile,
        expiresAt: new Date(changedAt.getTime() + clientIdempotencyLifetimeMs),
        changedAt,
        event: {
          accountId: account.id,
          actor: 'learner',
          action: currentPhoneDigest
            ? 'learner.phone.rebinding_verified'
            : 'learner.phone.binding_verified',
          sessionId: input.principal.session.id,
          requestId: input.requestId,
          occurredAt: changedAt,
          retainUntil: retainUntil(changedAt),
        },
      })
      if (result === 'idempotencyConflict') {
        throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
      }
      if (result === 'phoneStateChanged') {
        throw new LearnerIdentityError('手机号状态已变化，请重新认证', 'REAUTHENTICATION_REQUIRED')
      }
      if (result === 'phoneConflict') {
        await recordFailureEvent({
          accountId: account.id,
          action: 'learner.phone.binding_conflict',
          requestId: input.requestId,
          occurredAt: changedAt,
        })
        throw new LearnerIdentityError('该手机号当前无法绑定', 'PHONE_ALREADY_BOUND')
      }
      if (result === 'replayed') {
        const current = await getAccount(account.id)
        if (!current) throw new TypeError('Idempotent phone binding account is missing')
        return readProfile(current)
      }
      return profile
    },

    async listLearners(input, actor) {
      assertLearnerAdminPermission(actor, 'read')
      const page = Math.max(1, Math.trunc(input.page ?? 1))
      const pageSize = Math.min(100, Math.max(1, Math.trunc(input.pageSize ?? 20)))
      const result = await dependencies.repository.listAdminLearners({
        query: input.query,
        status: input.status,
        createdFrom: input.createdFrom,
        createdBefore: input.createdBefore,
        activity: input.activity,
        page,
        pageSize,
      })
      if (!dependencies.activitySummaryReader || result.items.length === 0) return result
      const summaries = await dependencies.activitySummaryReader.readByAccountIds(
        result.items.map((item) => item.accountId),
      )
      return {
        ...result,
        items: result.items.map((item) => {
          const activitySummary = summaries.get(item.accountId)
          return activitySummary ? { ...item, activitySummary } : item
        }),
      }
    },

    async getLearnerDetail(accountId, actor) {
      assertLearnerAdminPermission(actor, 'read')
      const detail = await dependencies.repository.getAdminLearnerDetail(accountId)
      if (!detail || !dependencies.activitySummaryReader) return detail
      const summaries = await dependencies.activitySummaryReader.readByAccountIds([accountId])
      const activitySummary = summaries.get(accountId)
      return activitySummary ? { ...detail, activitySummary } : detail
    },

    async suspendLearner(accountId, reason, actor) {
      assertLearnerAdminPermission(actor, 'manage')
      const account = await getAccount(accountId)
      if (!account) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
      if (account.status !== 'active') {
        throw new LearnerIdentityError('只有正常账户可以停用', 'INVALID_STATE')
      }
      const changedAt = now()
      const changed = await dependencies.repository.transitionAccountStatus({
        accountId,
        from: 'active',
        to: 'suspended',
        changedAt,
        event: {
          accountId,
          actor: 'admin',
          actorAdminUserId: actor.adminUserId,
          action: 'learner.account.suspended',
          internalReason: normalizeAdminReason(reason),
          requestId: actor.requestId,
          occurredAt: changedAt,
          retainUntil: retainUntil(changedAt),
        },
      })
      if (!changed) throw new LearnerIdentityError('账户状态已发生变化', 'INVALID_STATE')
    },

    async restoreLearner(accountId, reason, actor) {
      assertLearnerAdminPermission(actor, 'manage')
      const account = await getAccount(accountId)
      if (!account) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
      if (account.status !== 'suspended') {
        throw new LearnerIdentityError('只有已停用账户可以恢复', 'INVALID_STATE')
      }
      const changedAt = now()
      const changed = await dependencies.repository.transitionAccountStatus({
        accountId,
        from: 'suspended',
        to: 'active',
        changedAt,
        event: {
          accountId,
          actor: 'admin',
          actorAdminUserId: actor.adminUserId,
          action: 'learner.account.restored',
          internalReason: normalizeAdminReason(reason),
          requestId: actor.requestId,
          occurredAt: changedAt,
          retainUntil: retainUntil(changedAt),
        },
      })
      if (!changed) throw new LearnerIdentityError('账户状态已发生变化', 'INVALID_STATE')
    },

    async revokeLearnerSession(accountId, sessionId, reason, actor) {
      assertLearnerAdminPermission(actor, 'manage')
      const account = await getAccount(accountId)
      if (!account) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
      if (account.status === 'closed') {
        throw new LearnerIdentityError('已关闭账户没有可撤销会话', 'INVALID_STATE')
      }
      const revokedAt = now()
      const revoked = await dependencies.repository.revokeAccountSessions({
        accountId,
        sessionId,
        revokedAt,
        reasonCode: 'admin_revoked',
        bumpSecurityVersion: false,
        event: {
          accountId,
          actor: 'admin',
          actorAdminUserId: actor.adminUserId,
          action: 'learner.session.revoked',
          sessionId,
          internalReason: normalizeAdminReason(reason),
          requestId: actor.requestId,
          occurredAt: revokedAt,
          retainUntil: retainUntil(revokedAt),
        },
      })
      if (!revoked) throw new LearnerIdentityError('会话不存在或已撤销', 'SESSION_NOT_FOUND')
    },

    async revokeAllLearnerSessions(accountId, reason, actor) {
      assertLearnerAdminPermission(actor, 'manage')
      const account = await getAccount(accountId)
      if (!account) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
      if (account.status === 'closed') {
        throw new LearnerIdentityError('已关闭账户没有可撤销会话', 'INVALID_STATE')
      }
      const revokedAt = now()
      const revoked = await dependencies.repository.revokeAccountSessions({
        accountId,
        revokedAt,
        reasonCode: 'admin_revoked_all',
        bumpSecurityVersion: true,
        event: {
          accountId,
          actor: 'admin',
          actorAdminUserId: actor.adminUserId,
          action: 'learner.sessions.revoked_all',
          internalReason: normalizeAdminReason(reason),
          requestId: actor.requestId,
          occurredAt: revokedAt,
          retainUntil: retainUntil(revokedAt),
        },
      })
      if (!revoked) throw new LearnerIdentityError('学习者账户不存在', 'ACCOUNT_NOT_FOUND')
    },

    async initiateClosure(input) {
      if (!input.confirmed) {
        throw new LearnerIdentityError('请确认账户关闭后不可恢复', 'CLOSURE_INVALID')
      }
      if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 160) {
        throw new LearnerIdentityError('幂等键无效', 'INVALID_INPUT')
      }
      if (!input.closureReauthToken.trim()) {
        throw new LearnerIdentityError('需要重新完成微信认证', 'REAUTHENTICATION_REQUIRED')
      }
      const requestedAt = now()
      const reauthTokenDigest = digestClientCredential(input.closureReauthToken, credentialKey)
      const idempotencyKeyDigest = digestClientCredential(
        `closure-create-key\0${input.idempotencyKey}`,
        credentialKey,
      )
      const requestDigest = digestClientCredential(
        `closure-create-request\0${reauthTokenDigest}\0${String(input.confirmed)}`,
        credentialKey,
      )
      const token = await dependencies.repository.findActionToken(reauthTokenDigest)
      const replay = token
        ? null
        : await dependencies.repository.findIdempotencyRecordByRequest({
            operation: 'account.closure.create',
            keyDigest: idempotencyKeyDigest,
            requestDigest,
            now: requestedAt,
          })
      if (token?.purpose !== 'closureReauth' && !replay) {
        throw new LearnerIdentityError('关闭重新认证凭证无效或已使用', 'REAUTHENTICATION_REQUIRED')
      }
      const accountId = token?.accountId ?? replay?.accountId
      const account = accountId ? await getAccount(accountId) : null
      if (!account)
        throw new LearnerIdentityError('关闭重新认证凭证无效', 'REAUTHENTICATION_REQUIRED')
      const result = await dependencies.repository.initiateClosure({
        accountId: account.id,
        expectedStatus: account.status === 'suspended' ? 'suspended' : 'active',
        reauthTokenDigest,
        idempotencyKeyDigest,
        requestDigest,
        idempotencyExpiresAt: new Date(requestedAt.getTime() + clientIdempotencyLifetimeMs),
        requestedAt,
        scheduledFor: new Date(requestedAt.getTime() + closureWaitingPeriodMs),
        participantKeys: requiredClosureParticipantKeys(dependencies.closureParticipants),
        event: {
          accountId: account.id,
          actor: 'learner',
          action: 'learner.closure.requested',
          requestId: input.requestId,
          occurredAt: requestedAt,
          retainUntil: retainUntil(requestedAt),
        },
      })
      if (result.status === 'idempotencyConflict') {
        throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
      }
      if (result.status === 'invalid') {
        throw new LearnerIdentityError('关闭重新认证凭证无效或已使用', 'REAUTHENTICATION_REQUIRED')
      }
      return result.request
    },

    async cancelClosure(input) {
      if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 160) {
        throw new LearnerIdentityError('幂等键无效', 'INVALID_INPUT')
      }
      const cancelledAt = now()
      const actionTokenDigest = digestClientCredential(input.closureActionToken, credentialKey)
      const idempotencyKeyDigest = digestClientCredential(
        `closure-cancel-key\0${input.idempotencyKey}`,
        credentialKey,
      )
      const requestDigest = digestClientCredential(
        `closure-cancel-request\0${input.closureRequestId}\0${actionTokenDigest}`,
        credentialKey,
      )
      const token = await dependencies.repository.findActionToken(actionTokenDigest)
      const replay = token
        ? null
        : await dependencies.repository.findIdempotencyRecordByRequest({
            operation: 'account.closure.cancel',
            keyDigest: idempotencyKeyDigest,
            requestDigest,
            now: cancelledAt,
          })
      if (
        (token?.purpose !== 'closureCancel' ||
          !token.closureRequestId ||
          !token.channel ||
          !token.priorStatus ||
          token.closureRequestId !== input.closureRequestId) &&
        !replay
      ) {
        throw new LearnerIdentityError('关闭恢复凭证无效或已过期', 'CLOSURE_INVALID')
      }

      const accountId = token?.accountId ?? replay?.accountId
      if (!accountId) throw new LearnerIdentityError('关闭恢复凭证无效', 'CLOSURE_INVALID')

      const result = await dependencies.repository.cancelClosure({
        accountId,
        closureRequestId: input.closureRequestId,
        actionTokenDigest,
        idempotencyKeyDigest,
        requestDigest,
        idempotencyExpiresAt: new Date(cancelledAt.getTime() + clientIdempotencyLifetimeMs),
        cancelledAt,
        event: {
          accountId,
          actor: 'learner',
          action: 'learner.closure.cancelled',
          requestId: input.requestId,
          occurredAt: cancelledAt,
          retainUntil: retainUntil(cancelledAt),
        },
      })
      if (result.status === 'idempotencyConflict') {
        throw new LearnerIdentityError('幂等键已用于其他请求', 'IDEMPOTENCY_CONFLICT')
      }
      if (result.status === 'invalid') {
        throw new LearnerIdentityError('关闭恢复凭证无效或已使用', 'CLOSURE_INVALID')
      }
      return {
        account: result.account,
        closureRequestId: result.request.id,
        priorStatus: result.request.priorStatus,
      }
    },

    async finalizeDueClosures(limit = 10) {
      const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)))
      const participants = new Map(
        dependencies.closureParticipants?.map((participant) => [participant.key, participant]) ??
          [],
      )
      let completed = 0
      let deferred = 0
      for (let index = 0; index < boundedLimit; index += 1) {
        const claim = await dependencies.repository.claimDueClosure(now())
        if (!claim) break
        let failed = false
        for (const state of claim.participants) {
          if (state.completedAt || state.key === 'learner-identity') continue
          const participant = participants.get(state.key)
          if (!participant) {
            await dependencies.repository.recordClosureParticipantFailure(
              claim.request.id,
              state.key,
              `participant_unavailable:${state.key}`,
              new Date(now().getTime() + closureRetryDelayMs),
            )
            deferred += 1
            failed = true
            break
          }
          try {
            await participant.finalize({
              closureRequestId: claim.request.id,
              accountId: claim.request.accountId,
            })
            await dependencies.repository.markClosureParticipantCompleted(
              claim.request.id,
              state.key,
              now(),
            )
          } catch {
            await dependencies.repository.recordClosureParticipantFailure(
              claim.request.id,
              state.key,
              `participant_failed:${state.key}`,
              new Date(now().getTime() + closureRetryDelayMs),
            )
            deferred += 1
            failed = true
            break
          }
        }
        if (failed) continue
        const identityCompleted = await dependencies.repository.finalizeIdentityClosure(
          claim.request.id,
          now(),
        )
        if (identityCompleted) completed += 1
        else {
          await dependencies.repository.recordClosureParticipantFailure(
            claim.request.id,
            'learner-identity',
            'participant_failed:learner-identity',
            new Date(now().getTime() + closureRetryDelayMs),
          )
          deferred += 1
        }
      }
      return { completed, deferred }
    },

    async pruneExpiredLearnerIdentityRecords(cutoff = now()) {
      return dependencies.repository.pruneExpiredRecords(cutoff)
    },
  }
}

function requiredClosureParticipantKeys(
  participants: readonly ClosureParticipant[] | undefined,
): string[] {
  return [
    ...new Set([
      'learning-facts',
      ...(participants?.map((participant) => participant.key) ?? []),
      'learner-identity',
    ]),
  ]
}
