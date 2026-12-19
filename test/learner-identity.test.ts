import { describe, expect, it } from 'vitest'
import type {
  LearnerAccessPrincipal,
  LearnerAccount,
  LearnerAccountStatus,
  LearnerIdentityService,
} from '@/modules/learner-identity/contracts'
import { assertLearnerCapability } from '@/modules/learner-identity/domain'
import { normalizeLearnerNickname } from '@/modules/learner-identity/nickname'
import { createPkceS256Challenge } from '@/modules/learner-identity/oauth'
import { encryptPhoneNumber } from '@/modules/learner-identity/phone-protection'
import {
  createLearnerProfileSeed,
  learnerAvatarPresetIds,
} from '@/modules/learner-identity/profile'
import { LearnerProviderError } from '@/modules/learner-identity/provider-adapters'
import type {
  BindPhoneIdentityInput,
  ClaimedClosureRequest,
  CreateClientSessionInput,
  LearnerAccountRepository,
  LearnerEventInput,
  LearnerIdentitySummary,
  ResolveStoredProviderAccountInput,
  RotateRefreshSessionInput,
  StoredAccessSession,
  StoredActionToken,
  StoredHandoff,
  StoredOAuthTransaction,
  StoredRefreshCredential,
} from '@/modules/learner-identity/repository'
import { createLearnerIdentityService } from '@/modules/learner-identity/service'
import { digestProviderSubject } from '@/modules/learner-identity/subject-digest'

const subjectDigestKey = Buffer.alloc(32, 7).toString('base64')
const now = new Date('2026-09-12T08:00:00.000Z')

function account(status: LearnerAccountStatus = 'active'): LearnerAccount {
  return {
    id: 'account-1',
    status,
    securityVersion: 1,
    nickname: status === 'closed' ? null : '学习者·2345',
    avatarPresetId: status === 'closed' ? null : 'anonymous-avatar-01',
    customAvatarId: null,
    lastAuthenticatedAt: now,
    suspendedAt: status === 'suspended' ? now : null,
    closurePendingAt: status === 'closurePending' ? now : null,
    closedAt: status === 'closed' ? now : null,
    createdAt: now,
    updatedAt: now,
  }
}

function accessPrincipal(channel: 'wechat' | 'qq' = 'wechat'): LearnerAccessPrincipal {
  const learnerAccount = account()
  return {
    account: learnerAccount,
    session: {
      id: 'session-1',
      accountId: learnerAccount.id,
      channel,
      familyId: 'family-1',
      securityVersion: learnerAccount.securityVersion,
      client: null,
      issuedAt: now,
      lastUsedAt: now,
      revokedAt: null,
    },
  }
}

async function createWechatClosure(
  service: LearnerIdentityService,
  authorizationCode = 'fresh-wechat-code',
  idempotencyKey = 'wechat-closure-request',
) {
  const reauth = await service.loginWithWechat(authorizationCode, 'accountClosure')
  if (reauth.purpose !== 'accountClosure') throw new Error('expected closure reauth credential')
  return service.initiateClosure({
    closureReauthToken: reauth.closureReauthToken,
    confirmed: true,
    idempotencyKey,
  })
}

class FakeLearnerAccountRepository implements LearnerAccountRepository {
  readonly inputs: ResolveStoredProviderAccountInput[] = []
  readonly sessionInputs: CreateClientSessionInput[] = []
  storedAccount: LearnerAccount | null = account()
  storedAccessSession: StoredAccessSession | null = null
  storedAccessTokenDigest: string | null = null
  storedOAuthTransaction: StoredOAuthTransaction | null = null
  storedOAuthStateDigest: string | null = null
  readonly claimedOAuthStateDigests = new Set<string>()
  storedHandoff: StoredHandoff | null = null
  storedHandoffDigest: string | null = null
  readonly consumedHandoffDigests = new Set<string>()
  storedRefreshCredential: StoredRefreshCredential | null = null
  currentRefreshTokenDigest: string | null = null
  readonly refreshHistory = new Map<string, { replacementRotation: number; graceExpiresAt: Date }>()
  readonly actionTokenInputs: Parameters<LearnerAccountRepository['createActionToken']>[0][] = []
  identitySummary: LearnerIdentitySummary = { loginProviders: ['wechat'], maskedPhone: null }
  readonly nicknameRequests = new Map<string, string>()
  readonly nicknameInputs: Parameters<LearnerAccountRepository['updateNickname']>[0][] = []
  readonly phoneInputs: BindPhoneIdentityInput[] = []
  readonly phoneIdempotency = new Map<
    string,
    { requestDigest: string; response: Record<string, unknown>; expiresAt: Date }
  >()
  activePhoneDigest: string | null = null
  phoneConflict = false
  readonly adminEvents: LearnerEventInput[] = []
  readonly identityEvents: LearnerEventInput[] = []
  activeClosure: import('@/modules/learner-identity/contracts').LearnerClosureRequest | null = null
  readonly storedActionTokens = new Map<string, StoredActionToken>()
  closureParticipantStates: ClaimedClosureRequest['participants'] = []
  pruneResult = 0
  closureRetryAt: Date | null = null

  async resolveOrCreateProviderAccount(input: ResolveStoredProviderAccountInput) {
    this.inputs.push(input)
    if (!this.storedAccount) throw new Error('missing fake account')
    return { account: this.storedAccount, created: this.inputs.length === 1 }
  }

  async findAccount() {
    return this.storedAccount
  }

  async findProviderAccount() {
    return this.storedAccount
  }

  async createClientSession(input: CreateClientSessionInput) {
    this.sessionInputs.push(input)
    const session = {
      id: 'session-1',
      accountId: input.account.id,
      channel: input.channel,
      familyId: 'family-1',
      securityVersion: input.account.securityVersion,
      client: input.client ?? null,
      issuedAt: input.issuedAt,
      lastUsedAt: input.issuedAt,
      revokedAt: null,
    }
    this.storedAccessTokenDigest = input.accessTokenDigest
    this.storedAccessSession = {
      account: input.account,
      session,
      accessTokenExpiresAt: input.accessTokenExpiresAt,
      accessTokenRevokedAt: null,
    }
    if (input.refresh) {
      this.currentRefreshTokenDigest = input.refresh.tokenDigest
      this.storedRefreshCredential = {
        account: input.account,
        session,
        currentRefreshTokenDigest: input.refresh.tokenDigest,
        refreshRotation: 0,
        refreshIdleExpiresAt: input.refresh.idleExpiresAt,
        refreshAbsoluteExpiresAt: input.refresh.absoluteExpiresAt,
        source: 'current',
        replacementRotation: null,
        graceExpiresAt: null,
      }
    }
    if (input.event) this.identityEvents.push({ ...input.event, sessionId: session.id })
    return session
  }

  async findAccessSessionByDigest(tokenDigest: string) {
    return tokenDigest === this.storedAccessTokenDigest ? this.storedAccessSession : null
  }

  async touchAccessSession(_sessionId: string, _tokenDigest: string, usedAt: Date) {
    if (this.storedAccessSession) {
      this.storedAccessSession = {
        ...this.storedAccessSession,
        session: { ...this.storedAccessSession.session, lastUsedAt: usedAt },
      }
    }
    if (this.storedRefreshCredential) {
      this.storedRefreshCredential = {
        ...this.storedRefreshCredential,
        session: { ...this.storedRefreshCredential.session, lastUsedAt: usedAt },
      }
    }
  }

  async revokeClientSession(
    sessionId: string,
    revokedAt: Date,
    _reasonCode: string,
    event?: LearnerEventInput,
  ) {
    if (this.storedAccessSession) {
      this.storedAccessSession = {
        ...this.storedAccessSession,
        session: { ...this.storedAccessSession.session, revokedAt },
      }
    }
    if (this.storedRefreshCredential) {
      this.storedRefreshCredential = {
        ...this.storedRefreshCredential,
        session: { ...this.storedRefreshCredential.session, revokedAt },
      }
    }
    if (event) this.identityEvents.push({ ...event, sessionId })
  }

  async createOAuthTransaction(
    input: Parameters<LearnerAccountRepository['createOAuthTransaction']>[0],
  ) {
    this.storedOAuthStateDigest = input.stateDigest
    this.storedOAuthTransaction = {
      id: 'oauth-1',
      purpose: input.purpose,
      accountId: input.accountId,
      codeChallenge: input.codeChallenge,
      callbackContext: input.callbackContext,
      expiresAt: input.expiresAt,
    }
  }

  async claimOAuthTransaction(
    input: Parameters<LearnerAccountRepository['claimOAuthTransaction']>[0],
  ) {
    if (this.claimedOAuthStateDigests.has(input.stateDigest)) return { status: 'replayed' as const }
    if (
      input.stateDigest !== this.storedOAuthStateDigest ||
      input.callbackContext !== this.storedOAuthTransaction?.callbackContext
    ) {
      return { status: 'invalid' as const }
    }
    if (this.storedOAuthTransaction.expiresAt.getTime() <= input.claimedAt.getTime()) {
      return { status: 'expired' as const }
    }
    const transaction = this.storedOAuthTransaction
    this.claimedOAuthStateDigests.add(input.stateDigest)
    this.storedOAuthStateDigest = null
    return { status: 'claimed' as const, transaction }
  }

  async completeOAuthTransaction(
    input: Parameters<LearnerAccountRepository['completeOAuthTransaction']>[0],
  ) {
    if (!this.storedOAuthTransaction) throw new Error('missing fake OAuth transaction')
    this.storedHandoffDigest = input.handoffCodeDigest
    this.storedHandoff = {
      ...this.storedOAuthTransaction,
      handoffId: 'handoff-1',
      accountId: input.accountId,
      expiresAt: input.handoffExpiresAt,
    }
  }

  async consumeHandoffCode(codeDigest: string, consumedAt: Date) {
    if (this.consumedHandoffDigests.has(codeDigest)) return { status: 'replayed' as const }
    if (codeDigest !== this.storedHandoffDigest || !this.storedHandoff) {
      return { status: 'invalid' as const }
    }
    if (this.storedHandoff.expiresAt.getTime() <= consumedAt.getTime()) {
      return { status: 'expired' as const }
    }
    const handoff = this.storedHandoff
    this.consumedHandoffDigests.add(codeDigest)
    this.storedHandoffDigest = null
    return { status: 'consumed' as const, handoff }
  }

  async createActionToken(input: Parameters<LearnerAccountRepository['createActionToken']>[0]) {
    this.actionTokenInputs.push(input)
    this.storedActionTokens.set(input.tokenDigest, {
      accountId: input.accountId,
      purpose: input.purpose,
      closureRequestId: input.closureRequestId ?? null,
      channel: input.channel ?? null,
      priorStatus: this.activeClosure?.priorStatus ?? null,
      expiresAt: input.expiresAt,
      consumedAt: null,
    })
    if (input.event) this.identityEvents.push(input.event)
  }

  async findRefreshCredential(tokenDigest: string): Promise<StoredRefreshCredential | null> {
    if (!this.storedRefreshCredential) return null
    if (tokenDigest === this.currentRefreshTokenDigest) {
      return { ...this.storedRefreshCredential, source: 'current' }
    }
    const history = this.refreshHistory.get(tokenDigest)
    if (!history) return null
    return {
      ...this.storedRefreshCredential,
      source: 'history',
      replacementRotation: history.replacementRotation,
      graceExpiresAt: history.graceExpiresAt,
    }
  }

  async rotateRefreshSession(input: RotateRefreshSessionInput) {
    if (
      !this.storedRefreshCredential ||
      this.currentRefreshTokenDigest !== input.expectedCurrentDigest
    ) {
      return false
    }
    this.refreshHistory.set(input.expectedCurrentDigest, {
      replacementRotation: input.nextRotation,
      graceExpiresAt: input.graceExpiresAt,
    })
    this.currentRefreshTokenDigest = input.nextRefreshTokenDigest
    this.storedRefreshCredential = {
      ...this.storedRefreshCredential,
      currentRefreshTokenDigest: input.nextRefreshTokenDigest,
      refreshRotation: input.nextRotation,
      refreshIdleExpiresAt: input.nextIdleExpiresAt,
      source: 'current',
      replacementRotation: null,
      graceExpiresAt: null,
    }
    if (!this.storedAccessSession) throw new Error('missing fake access session')
    this.storedAccessTokenDigest = input.accessTokenDigest
    this.storedAccessSession = {
      ...this.storedAccessSession,
      accessTokenExpiresAt: input.accessTokenExpiresAt,
      accessTokenRevokedAt: null,
    }
    if (input.event) this.identityEvents.push({ ...input.event, sessionId: input.sessionId })
    return true
  }

  async getIdentitySummary() {
    return {
      loginProviders: [...this.identitySummary.loginProviders],
      maskedPhone: this.identitySummary.maskedPhone,
    }
  }

  async getActivePhoneDigest() {
    return this.activePhoneDigest
  }

  async getIdempotencyRecord(input: { accountId: string; operation: string; keyDigest: string }) {
    return (
      this.phoneIdempotency.get(`${input.accountId}:${input.operation}:${input.keyDigest}`) ?? null
    )
  }

  async findIdempotencyRecordByRequest(
    input: Parameters<LearnerAccountRepository['findIdempotencyRecordByRequest']>[0],
  ) {
    const suffix = `:${input.operation}:${input.keyDigest}`
    for (const [key, record] of this.phoneIdempotency) {
      if (
        key.endsWith(suffix) &&
        record.requestDigest === input.requestDigest &&
        record.expiresAt.getTime() > input.now.getTime()
      ) {
        return { accountId: key.slice(0, -suffix.length), ...record }
      }
    }
    return null
  }

  async updateNickname(input: Parameters<LearnerAccountRepository['updateNickname']>[0]) {
    this.nicknameInputs.push(input)
    const existing = this.nicknameRequests.get(input.idempotencyKeyDigest)
    if (existing)
      return existing === input.requestDigest ? ('replayed' as const) : ('conflict' as const)
    this.nicknameRequests.set(input.idempotencyKeyDigest, input.requestDigest)
    if (!this.storedAccount) throw new Error('missing fake account')
    this.storedAccount = {
      ...this.storedAccount,
      nickname: input.nickname,
      updatedAt: input.updatedAt,
    }
    return 'updated' as const
  }

  async bindPhoneIdentity(input: BindPhoneIdentityInput) {
    this.phoneInputs.push(input)
    if (this.phoneConflict) return 'phoneConflict' as const
    const key = `${input.accountId}:profile.phone.wechat.put:${input.idempotencyKeyDigest}`
    const existing = this.phoneIdempotency.get(key)
    if (existing) {
      return existing.requestDigest === input.requestDigest
        ? ('replayed' as const)
        : ('idempotencyConflict' as const)
    }
    this.phoneIdempotency.set(key, {
      requestDigest: input.requestDigest,
      response: input.response,
      expiresAt: input.expiresAt,
    })
    if ((this.activePhoneDigest ?? null) !== input.authorizedPreviousPhoneDigest) {
      this.phoneIdempotency.delete(key)
      return 'phoneStateChanged' as const
    }
    if (this.activePhoneDigest === input.phoneDigest) return 'unchanged' as const
    this.activePhoneDigest = input.phoneDigest
    this.identitySummary.maskedPhone = input.subjectHint
    return 'bound' as const
  }

  async appendLearnerEvent(input: LearnerEventInput) {
    this.identityEvents.push(input)
  }

  async listAdminLearners(input: Parameters<LearnerAccountRepository['listAdminLearners']>[0]) {
    if (!this.storedAccount)
      return { items: [], total: 0, page: input.page, pageSize: input.pageSize }
    return {
      items: [
        {
          accountId: this.storedAccount.id,
          status: this.storedAccount.status,
          nickname: this.storedAccount.nickname,
          avatarPresetId: this.storedAccount.avatarPresetId,
          customAvatarId: this.storedAccount.customAvatarId,
          loginProviders: [...this.identitySummary.loginProviders],
          maskedPhone: this.identitySummary.maskedPhone,
          activeSessionCount:
            this.storedAccessSession && !this.storedAccessSession.session.revokedAt ? 1 : 0,
          lastAuthenticatedAt: this.storedAccount.lastAuthenticatedAt,
          createdAt: this.storedAccount.createdAt,
        },
      ],
      total: 1,
      page: input.page,
      pageSize: input.pageSize,
    }
  }

  async getAdminLearnerDetail() {
    if (!this.storedAccount) return null
    const page = await this.listAdminLearners({ page: 1, pageSize: 20 })
    const item = page.items[0]
    if (!item) return null
    return {
      ...item,
      securityVersion: this.storedAccount.securityVersion,
      sessions: this.storedAccessSession
        ? [
            {
              ...this.storedAccessSession.session,
              active: !this.storedAccessSession.session.revokedAt,
              networkRegion: this.sessionInputs.at(-1)?.networkRegion ?? null,
            },
          ]
        : [],
      events: [],
    }
  }

  async transitionAccountStatus(
    input: Parameters<LearnerAccountRepository['transitionAccountStatus']>[0],
  ) {
    if (!this.storedAccount || this.storedAccount.status !== input.from) return false
    this.adminEvents.push(input.event)
    this.storedAccount = {
      ...this.storedAccount,
      status: input.to,
      securityVersion: this.storedAccount.securityVersion + 1,
      suspendedAt: input.to === 'suspended' ? input.changedAt : null,
      updatedAt: input.changedAt,
    }
    if (input.to === 'suspended' && this.storedAccessSession) {
      this.storedAccessSession = {
        ...this.storedAccessSession,
        account: this.storedAccount,
        session: { ...this.storedAccessSession.session, revokedAt: input.changedAt },
      }
    }
    return true
  }

  async revokeAccountSessions(
    input: Parameters<LearnerAccountRepository['revokeAccountSessions']>[0],
  ) {
    if (!this.storedAccount) return false
    if (input.sessionId && this.storedAccessSession?.session.id !== input.sessionId) return false
    this.adminEvents.push(input.event)
    if (input.bumpSecurityVersion) {
      this.storedAccount = {
        ...this.storedAccount,
        securityVersion: this.storedAccount.securityVersion + 1,
        updatedAt: input.revokedAt,
      }
    }
    if (this.storedAccessSession) {
      this.storedAccessSession = {
        ...this.storedAccessSession,
        account: this.storedAccount,
        session: { ...this.storedAccessSession.session, revokedAt: input.revokedAt },
      }
    }
    return true
  }

  async findActiveClosureRequest() {
    return this.activeClosure?.status === 'pending' || this.activeClosure?.status === 'finalizing'
      ? this.activeClosure
      : null
  }

  async findActionToken(tokenDigest: string) {
    return this.storedActionTokens.get(tokenDigest) ?? null
  }

  async initiateClosure(input: Parameters<LearnerAccountRepository['initiateClosure']>[0]) {
    const key = `${input.accountId}:account.closure.create:${input.idempotencyKeyDigest}`
    const existing = this.phoneIdempotency.get(key)
    if (existing && existing.expiresAt.getTime() > input.requestedAt.getTime()) {
      if (existing.requestDigest !== input.requestDigest) {
        return { status: 'idempotencyConflict' as const }
      }
      if (!this.activeClosure) return { status: 'invalid' as const }
      return { status: 'replayed' as const, request: this.activeClosure }
    }
    if (existing) this.phoneIdempotency.delete(key)
    if (!this.storedAccount || this.storedAccount.status !== input.expectedStatus) {
      return { status: 'invalid' as const }
    }
    const token = this.storedActionTokens.get(input.reauthTokenDigest)
    if (
      token?.purpose !== 'closureReauth' ||
      token.accountId !== input.accountId ||
      token.consumedAt ||
      token.expiresAt.getTime() <= input.requestedAt.getTime()
    ) {
      return { status: 'invalid' as const }
    }
    this.storedActionTokens.set(input.reauthTokenDigest, {
      ...token,
      consumedAt: input.requestedAt,
    })
    this.adminEvents.push(input.event)
    this.activeClosure = {
      id: 'closure-1',
      accountId: input.accountId,
      priorStatus: input.expectedStatus,
      status: 'pending',
      requestedAt: input.requestedAt,
      scheduledFor: input.scheduledFor,
      cancelledAt: null,
      completedAt: null,
    }
    this.closureParticipantStates = input.participantKeys.map((key) => ({
      key,
      completedAt: null,
    }))
    this.storedAccount = {
      ...this.storedAccount,
      status: 'closurePending',
      securityVersion: this.storedAccount.securityVersion + 1,
      closurePendingAt: input.requestedAt,
      updatedAt: input.requestedAt,
    }
    if (this.storedAccessSession) {
      this.storedAccessSession = {
        ...this.storedAccessSession,
        account: this.storedAccount,
        session: { ...this.storedAccessSession.session, revokedAt: input.requestedAt },
      }
    }
    this.phoneIdempotency.set(key, {
      requestDigest: input.requestDigest,
      response: { closureRequestId: this.activeClosure.id },
      expiresAt: input.idempotencyExpiresAt,
    })
    return { status: 'applied' as const, request: this.activeClosure }
  }

  async cancelClosure(input: Parameters<LearnerAccountRepository['cancelClosure']>[0]) {
    const key = `${input.accountId}:account.closure.cancel:${input.idempotencyKeyDigest}`
    const existing = this.phoneIdempotency.get(key)
    if (existing && existing.expiresAt.getTime() > input.cancelledAt.getTime()) {
      if (existing.requestDigest !== input.requestDigest) {
        return { status: 'idempotencyConflict' as const }
      }
      if (!this.activeClosure || !this.storedAccount) return { status: 'invalid' as const }
      return {
        status: 'replayed' as const,
        request: this.activeClosure,
        account: this.storedAccount,
      }
    }
    if (existing) this.phoneIdempotency.delete(key)
    const token = this.storedActionTokens.get(input.actionTokenDigest)
    if (
      token?.purpose !== 'closureCancel' ||
      !this.activeClosure ||
      this.activeClosure.status !== 'pending' ||
      this.activeClosure.scheduledFor.getTime() <= input.cancelledAt.getTime() ||
      token.closureRequestId !== this.activeClosure.id ||
      token.consumedAt ||
      !this.storedAccount
    ) {
      return { status: 'invalid' as const }
    }
    this.storedActionTokens.set(input.actionTokenDigest, {
      ...token,
      consumedAt: input.cancelledAt,
    })
    this.activeClosure = {
      ...this.activeClosure,
      status: 'cancelled',
      cancelledAt: input.cancelledAt,
    }
    this.storedAccount = {
      ...this.storedAccount,
      status: this.activeClosure.priorStatus,
      securityVersion: this.storedAccount.securityVersion + 1,
      closurePendingAt: null,
      updatedAt: input.cancelledAt,
    }
    this.adminEvents.push(input.event)
    this.phoneIdempotency.set(key, {
      requestDigest: input.requestDigest,
      response: { closureRequestId: this.activeClosure.id },
      expiresAt: input.idempotencyExpiresAt,
    })
    return {
      status: 'applied' as const,
      request: this.activeClosure,
      account: this.storedAccount,
    }
  }

  async claimDueClosure(claimedAt: Date) {
    if (
      this.activeClosure?.status !== 'pending' ||
      this.activeClosure.scheduledFor.getTime() > claimedAt.getTime() ||
      (this.closureRetryAt !== null && this.closureRetryAt.getTime() > claimedAt.getTime())
    ) {
      return null
    }
    this.activeClosure = { ...this.activeClosure, status: 'finalizing' }
    return { request: this.activeClosure, participants: [...this.closureParticipantStates] }
  }

  async markClosureParticipantCompleted(_requestId: string, key: string, completedAt: Date) {
    this.closureParticipantStates = this.closureParticipantStates.map((state) =>
      state.key === key ? { ...state, completedAt } : state,
    )
  }

  async recordClosureParticipantFailure(
    _requestId: string,
    _key: string,
    _failureCode: string,
    retryAt: Date,
  ) {
    this.closureRetryAt = retryAt
    if (this.activeClosure) this.activeClosure = { ...this.activeClosure, status: 'pending' }
  }

  async finalizeIdentityClosure(_requestId: string, closedAt: Date) {
    if (
      !this.activeClosure ||
      this.closureParticipantStates.some(
        (state) => state.key !== 'learner-identity' && !state.completedAt,
      ) ||
      !this.storedAccount
    ) {
      return false
    }
    this.closureParticipantStates = this.closureParticipantStates.map((state) =>
      state.key === 'learner-identity' ? { ...state, completedAt: closedAt } : state,
    )
    this.activeClosure = { ...this.activeClosure, status: 'completed', completedAt: closedAt }
    this.storedAccount = {
      ...this.storedAccount,
      status: 'closed',
      securityVersion: this.storedAccount.securityVersion + 1,
      nickname: null,
      avatarPresetId: null,
      lastAuthenticatedAt: null,
      suspendedAt: null,
      closurePendingAt: null,
      closedAt,
      updatedAt: closedAt,
    }
    this.identitySummary = { loginProviders: [], maskedPhone: null }
    this.storedAccessSession = null
    return true
  }

  async pruneExpiredRecords() {
    return this.pruneResult
  }
}

describe('learner profile seeds', () => {
  it('pairs an English given name with a Chinese image and uses the avatar registry', () => {
    let next = 0
    const profile = createLearnerProfileSeed((upperExclusive) => {
      const selected = next % upperExclusive
      next += 1
      return selected
    })

    expect(profile.nickname).toBe('Ada·晴空')
    expect(learnerAvatarPresetIds).toContain(profile.avatarPresetId)
    expect(learnerAvatarPresetIds).toHaveLength(20)
  })
})

describe('provider subject protection', () => {
  it('produces a keyed, context-scoped digest instead of retaining the subject', () => {
    const qq = digestProviderSubject(
      { provider: 'qq', providerAppId: 'app-1', providerSubject: 'provider-user-42' },
      subjectDigestKey,
    )
    const wechat = digestProviderSubject(
      { provider: 'wechat', providerAppId: 'app-1', providerSubject: 'provider-user-42' },
      subjectDigestKey,
    )

    expect(qq).toMatch(/^[a-f0-9]{64}$/u)
    expect(qq).not.toContain('provider-user-42')
    expect(qq).not.toBe(wechat)
  })
})

describe('learner account state gate', () => {
  it.each([
    ['active', 'ordinaryAccess'],
    ['active', 'closureReauth'],
    ['suspended', 'closureReauth'],
    ['closurePending', 'closureAction'],
  ] as const)('allows %s for %s', (status, capability) => {
    expect(() => assertLearnerCapability(account(status), capability)).not.toThrow()
  })

  it.each([
    ['suspended', 'ordinaryAccess'],
    ['closed', 'ordinaryAccess'],
    ['closed', 'closureReauth'],
    ['active', 'closureAction'],
  ] as const)('rejects %s for %s', (status, capability) => {
    expect(() => assertLearnerCapability(account(status), capability)).toThrowError(
      expect.objectContaining({ code: 'ACCOUNT_RESTRICTED' }),
    )
  })

  it('distinguishes closure-pending accounts from suspended accounts', () => {
    expect(() => assertLearnerCapability(account('closurePending'), 'ordinaryAccess')).toThrowError(
      expect.objectContaining({ code: 'ACCOUNT_CLOSURE_PENDING' }),
    )
  })
})

describe('learner identity service', () => {
  it('passes only a protected provider subject to persistence', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      secureRandomIndex: () => 0,
    })

    const result = await service.resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'wx-app',
      providerSubject: 'raw-open-id',
    })

    expect(result.created).toBe(true)
    expect(repository.inputs[0]).toMatchObject({
      provider: 'wechat',
      providerAppId: 'wx-app',
      authenticatedAt: now,
    })
    expect(repository.inputs[0]?.providerSubjectDigest).toMatch(/^[a-f0-9]{64}$/u)
    expect(JSON.stringify(repository.inputs[0])).not.toContain('raw-open-id')
  })

  it('applies the same state gate through the service seam', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.storedAccount = account('suspended')
    const service = createLearnerIdentityService({ repository, subjectDigestKey })

    await expect(service.requireCapability('account-1', 'ordinaryAccess')).rejects.toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
    })
    await expect(service.requireCapability('account-1', 'closureReauth')).resolves.toMatchObject({
      id: 'account-1',
      status: 'suspended',
    })
  })

  it('exchanges a WeChat code for a seven-day opaque access credential without refresh', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      secureRandomIndex: () => 0,
      createOpaqueCredential: () => 'opaque-wechat-access-token',
      wechatAdapter: {
        async resolveIdentity(authorizationCode) {
          expect(authorizationCode).toBe('one-time-wechat-code')
          return {
            provider: 'wechat',
            providerAppId: 'wx-app',
            providerSubject: 'raw-open-id',
          }
        },
      },
    })

    const client = {
      instanceId: 'client-instance-0001',
      runtime: 'devtools',
      platform: 'macos',
      appVersion: '1.0.0',
    } as const
    const login = await service.loginWithWechat('one-time-wechat-code', 'login', client)
    if (login.purpose !== 'login') throw new Error('expected WeChat login result')

    expect(login).toMatchObject({
      accessToken: 'opaque-wechat-access-token',
      sessionId: 'session-1',
    })
    expect(login.accessTokenExpiresAt).toEqual(new Date('2026-09-19T08:00:00.000Z'))
    expect(repository.sessionInputs[0]?.refresh).toBeUndefined()
    expect(repository.sessionInputs[0]?.client).toEqual(client)
    expect(JSON.stringify(repository.sessionInputs[0])).not.toContain('opaque-wechat-access-token')
    expect(JSON.stringify(repository.inputs[0])).not.toContain('raw-open-id')
  })

  it('records the requester IP on the login event and the resolved region on the session', async () => {
    const repository = new FakeLearnerAccountRepository()
    const lookups: string[] = []
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      secureRandomIndex: () => 0,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'raw-open-id' }
        },
      },
      async ipRegionResolver(ipAddress) {
        lookups.push(ipAddress)
        if (ipAddress === '10.0.0.1') throw new Error('lookup failed')
        return { country: '中国', province: '广东省', city: '深圳市' }
      },
    })

    await service.loginWithWechat('code-1', 'login', undefined, '120.229.0.1')
    expect(repository.sessionInputs[0]?.networkRegion).toEqual({
      country: '中国',
      province: '广东省',
      city: '深圳市',
    })
    expect(repository.identityEvents.at(-1)).toMatchObject({
      action: 'learner.auth.wechat_login_succeeded',
      ipAddress: '120.229.0.1',
    })

    await service.loginWithWechat('code-2', 'login', undefined, '10.0.0.1')
    expect(repository.sessionInputs[1]?.networkRegion).toBeNull()
    expect(repository.identityEvents.at(-1)?.ipAddress).toBe('10.0.0.1')

    await service.loginWithWechat('code-3', 'login')
    expect(repository.sessionInputs[2]?.networkRegion).toBeNull()
    expect(lookups).toEqual(['120.229.0.1', '10.0.0.1'])
  })

  it('authenticates, revokes, and then rejects the same access credential', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: () => 'opaque-wechat-access-token',
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'wx-app',
            providerSubject: 'raw-open-id',
          }
        },
      },
    })
    await service.loginWithWechat('wechat-code')

    const principal = await service.authenticateAccessToken('opaque-wechat-access-token')
    expect(principal.session.id).toBe('session-1')
    await service.revokeCurrentSession(principal)
    await expect(
      service.authenticateAccessToken('opaque-wechat-access-token'),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' })
  })

  it('does not issue a session when the account is suspended', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.storedAccount = account('suspended')
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return {
            provider: 'wechat',
            providerAppId: 'wx-app',
            providerSubject: 'raw-open-id',
          }
        },
      },
    })

    await expect(service.loginWithWechat('wechat-code')).rejects.toMatchObject({
      code: 'ACCOUNT_RESTRICTED',
    })
    expect(repository.sessionInputs).toHaveLength(0)
  })

  it('normalizes a WeChat provider failure and records no supplied credential', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatAdapter: {
        async resolveIdentity() {
          throw new Error('provider rejected secret-wechat-code')
        },
      },
    })

    await expect(service.loginWithWechat('secret-wechat-code')).rejects.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
      message: '身份认证失败',
    })
    expect(repository.identityEvents).toEqual([
      expect.objectContaining({
        accountId: null,
        action: 'learner.auth.wechat_provider_failed',
        occurredAt: now,
      }),
    ])
    expect(JSON.stringify(repository.identityEvents)).not.toContain('secret-wechat-code')
  })

  it('preserves a retryable WeChat Provider outage without recording credentials', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatAdapter: {
        async resolveIdentity() {
          throw new LearnerProviderError('UNAVAILABLE')
        },
      },
    })

    await expect(service.loginWithWechat('secret-wechat-code')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    })
    expect(JSON.stringify(repository.identityEvents)).not.toContain('secret-wechat-code')
  })
})

function requiredPkceChallenge(verifier: string): string {
  const challenge = createPkceS256Challenge(verifier)
  if (!challenge) throw new Error('test verifier must be valid')
  return challenge
}

function credentialSequence(...credentials: string[]): () => string {
  let index = 0
  return () => {
    const credential = credentials[index]
    index += 1
    if (!credential) throw new Error('fake credential sequence exhausted')
    return credential
  }
}

describe('QQ OAuth and refresh', () => {
  const verifier = 'a'.repeat(43)
  const challenge = requiredPkceChallenge(verifier)

  it('uses a ten-minute transaction and one-minute handoff before issuing QQ credentials', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      secureRandomIndex: () => 0,
      createOpaqueCredential: credentialSequence(
        'opaque-oauth-state',
        'opaque-handoff-code',
        'opaque-qq-access-token',
        'opaque-qq-refresh-token',
      ),
      qqAdapter: {
        async resolveIdentity(input) {
          expect(input).toEqual({
            authorizationCode: 'qq-authorization-code',
            callbackContext: 'https://contexta.example/auth/qq/callback',
          })
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'raw-qq-open-id' }
        },
      },
    })

    const started = await service.beginQqOAuth({
      purpose: 'login',
      codeChallenge: challenge,
      callbackContext: 'https://contexta.example/auth/qq/callback',
    })
    expect(started).toEqual({
      state: 'opaque-oauth-state',
      expiresAt: new Date('2026-09-12T08:10:00.000Z'),
    })
    expect(JSON.stringify(repository.storedOAuthTransaction)).not.toContain('opaque-oauth-state')

    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'qq-authorization-code',
      callbackContext: 'https://contexta.example/auth/qq/callback',
    })
    expect(callback).toEqual({
      handoffCode: 'opaque-handoff-code',
      expiresAt: new Date('2026-09-12T08:01:00.000Z'),
    })
    expect(JSON.stringify(repository.storedHandoff)).not.toContain('opaque-handoff-code')
    expect(JSON.stringify(repository.inputs)).not.toContain('raw-qq-open-id')

    const login = await service.exchangeQqHandoff(callback.handoffCode, verifier)
    expect(login).toMatchObject({
      purpose: 'login',
      accessToken: 'opaque-qq-access-token',
      accessTokenExpiresAt: new Date('2026-09-12T08:15:00.000Z'),
      refreshToken: 'opaque-qq-refresh-token',
      refreshIdleExpiresAt: new Date('2026-10-12T08:00:00.000Z'),
    })
    if (login.purpose !== 'login') throw new Error('expected QQ login result')
    expect(login.refreshAbsoluteExpiresAt).toEqual(new Date('2027-03-11T08:00:00.000Z'))
    expect(JSON.stringify(repository.sessionInputs[0])).not.toContain('opaque-qq-refresh-token')

    await expect(
      service.completeQqOAuthCallback({
        state: started.state,
        authorizationCode: 'qq-authorization-code',
        callbackContext: 'https://contexta.example/auth/qq/callback',
      }),
    ).rejects.toMatchObject({ code: 'OAUTH_CALLBACK_REPLAYED' })
  })

  it('consumes a handoff even when the verifier is wrong', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence('oauth-state', 'handoff-code'),
      qqAdapter: {
        async resolveIdentity() {
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'qq-subject' }
        },
      },
    })
    const started = await service.beginQqOAuth({
      purpose: 'login',
      codeChallenge: challenge,
      callbackContext: 'callback-context',
    })
    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'qq-code',
      callbackContext: 'callback-context',
    })

    await expect(
      service.exchangeQqHandoff(callback.handoffCode, 'b'.repeat(43)),
    ).rejects.toMatchObject({ code: 'HANDOFF_INVALID' })
    await expect(service.exchangeQqHandoff(callback.handoffCode, verifier)).rejects.toMatchObject({
      code: 'HANDOFF_REPLAYED',
    })
  })

  it('normalizes a QQ provider failure without recording OAuth credentials', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence('oauth-state'),
      qqAdapter: {
        async resolveIdentity() {
          throw new Error('provider rejected secret-qq-code')
        },
      },
    })
    const started = await service.beginQqOAuth({
      purpose: 'login',
      codeChallenge: challenge,
      callbackContext: 'callback-context',
    })

    await expect(
      service.completeQqOAuthCallback({
        state: started.state,
        authorizationCode: 'secret-qq-code',
        callbackContext: 'callback-context',
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', message: '身份认证失败' })
    expect(repository.identityEvents).toEqual([
      expect.objectContaining({
        accountId: null,
        action: 'learner.auth.qq_provider_failed',
        occurredAt: now,
      }),
    ])
    expect(JSON.stringify(repository.identityEvents)).not.toContain('secret-qq-code')
  })

  it('returns the same rotation during grace and revokes the family after replay', async () => {
    let currentTime = now
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => currentTime,
      createOpaqueCredential: credentialSequence(
        'oauth-state',
        'handoff-code',
        'initial-access-token',
        'initial-refresh-token',
      ),
      qqAdapter: {
        async resolveIdentity() {
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'qq-subject' }
        },
      },
    })
    const started = await service.beginQqOAuth({
      purpose: 'login',
      codeChallenge: challenge,
      callbackContext: 'callback-context',
    })
    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'qq-code',
      callbackContext: 'callback-context',
    })
    const login = await service.exchangeQqHandoff(callback.handoffCode, verifier)
    if (login.purpose !== 'login') throw new Error('expected QQ login result')

    const rotated = await service.refreshQqSession(login.refreshToken)
    const concurrent = await service.refreshQqSession(login.refreshToken)
    expect(concurrent).toEqual(rotated)
    expect(rotated.refreshToken).not.toBe(login.refreshToken)

    currentTime = new Date(now.getTime() + 10_001)
    await expect(service.refreshQqSession(login.refreshToken)).rejects.toMatchObject({
      code: 'REFRESH_TOKEN_REUSED',
    })
    expect(repository.storedRefreshCredential?.session.revokedAt).toEqual(currentTime)
  })

  it('issues only a closure reauth token for a suspended account', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.storedAccount = account('suspended')
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence(
        'closure-oauth-state',
        'closure-handoff-code',
        'closure-reauth-token',
      ),
      qqAdapter: {
        async resolveIdentity() {
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'qq-subject' }
        },
      },
    })
    const started = await service.beginQqOAuth({
      purpose: 'accountClosure',
      codeChallenge: challenge,
      callbackContext: 'closure-callback',
    })
    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'qq-code',
      callbackContext: 'closure-callback',
    })
    const result = await service.exchangeQqHandoff(callback.handoffCode, verifier)

    expect(result).toEqual({
      purpose: 'accountClosure',
      account: repository.storedAccount,
      closureReauthToken: 'closure-reauth-token',
      expiresAt: new Date('2026-09-12T08:10:00.000Z'),
    })
    expect(repository.sessionInputs).toHaveLength(0)
    expect(JSON.stringify(repository.actionTokenInputs[0])).not.toContain('closure-reauth-token')
  })
})

describe('learner profile and verified phone', () => {
  it('normalizes nickname graphemes and rejects invisible or oversized values', () => {
    expect(normalizeLearnerNickname('  Cafe\u0301  ')).toBe('Café')
    expect(() => normalizeLearnerNickname('line\nbreak')).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
    expect(() => normalizeLearnerNickname('a'.repeat(25))).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
    expect(() => normalizeLearnerNickname('\u200B')).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    )
  })

  it('encrypts phone numbers without retaining plaintext in the envelope', () => {
    const encrypted = encryptPhoneNumber('+8613812345678', subjectDigestKey)
    expect(encrypted).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u)
    expect(encrypted).not.toContain('13812345678')
  })

  it('updates nicknames idempotently without putting nickname values in the event', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({ repository, subjectDigestKey, now: () => now })
    const principal = accessPrincipal()

    const updated = await service.updateNickname({
      principal,
      nickname: '  Cafe\u0301  ',
      idempotencyKey: 'nickname-change-1',
      requestId: 'request-1',
    })
    expect(updated.nickname).toBe('Café')
    await expect(
      service.updateNickname({
        principal,
        nickname: 'Café',
        idempotencyKey: 'nickname-change-1',
      }),
    ).resolves.toMatchObject({ nickname: 'Café' })
    await expect(
      service.updateNickname({
        principal,
        nickname: 'Different name',
        idempotencyKey: 'nickname-change-1',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })

    expect(repository.nicknameInputs[0]?.event).toMatchObject({
      action: 'learner.profile.nickname_updated',
      accountId: 'account-1',
      sessionId: 'session-1',
      requestId: 'request-1',
    })
    expect(JSON.stringify(repository.nicknameInputs[0]?.event)).not.toContain('Café')
  })

  it('binds only a verified WeChat phone and exposes only its hint', async () => {
    const repository = new FakeLearnerAccountRepository()
    let phoneProviderCalls = 0
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatPhoneAdapter: {
        async resolvePhoneNumber(phoneCode) {
          phoneProviderCalls += 1
          expect(phoneCode).toBe('verified-phone-code')
          return { e164PhoneNumber: '+8613812345678' }
        },
      },
    })

    const profile = await service.bindWechatPhone({
      principal: accessPrincipal('wechat'),
      phoneCode: 'verified-phone-code',
      idempotencyKey: 'phone-binding-1',
    })
    expect(profile.maskedPhone).toBe('尾号 5678')
    expect(repository.phoneInputs[0]).toMatchObject({
      subjectHint: '尾号 5678',
      accountId: 'account-1',
    })
    expect(JSON.stringify(repository.phoneInputs[0])).not.toContain('+8613812345678')

    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal('wechat'),
        phoneCode: 'verified-phone-code',
        idempotencyKey: 'phone-binding-1',
      }),
    ).resolves.toEqual(profile)
    expect(phoneProviderCalls).toBe(1)
    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal('wechat'),
        phoneCode: 'different-phone-code',
        idempotencyKey: 'phone-binding-1',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
    expect(phoneProviderCalls).toBe(1)

    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal('qq'),
        phoneCode: 'verified-phone-code',
        idempotencyKey: 'phone-binding-qq',
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED' })
  })

  it('returns the same non-enumerating error when the verified phone is occupied', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.phoneConflict = true
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatPhoneAdapter: {
        async resolvePhoneNumber() {
          return { e164PhoneNumber: '+8613812345678' }
        },
      },
    })

    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal(),
        phoneCode: 'verified-phone-code',
        idempotencyKey: 'phone-conflict-1',
      }),
    ).rejects.toMatchObject({
      code: 'PHONE_ALREADY_BOUND',
      message: '该手机号当前无法绑定',
    })
  })

  it('requires a fresh WeChat login code only when replacing a different phone', async () => {
    const repository = new FakeLearnerAccountRepository()
    const reauthenticationCodes: string[] = []
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatAdapter: {
        async resolveIdentity(loginCode) {
          reauthenticationCodes.push(loginCode)
          return {
            provider: 'wechat',
            providerAppId: 'wechat-app',
            providerSubject: 'wechat-user',
          }
        },
      },
      wechatPhoneAdapter: {
        async resolvePhoneNumber(phoneCode) {
          return {
            e164PhoneNumber: phoneCode === 'first-phone-code' ? '+8613812345678' : '+8613912340000',
          }
        },
      },
    })

    await service.bindWechatPhone({
      principal: accessPrincipal('wechat'),
      phoneCode: 'first-phone-code',
      idempotencyKey: 'phone-first-bind',
    })
    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal('wechat'),
        phoneCode: 'replacement-phone-code',
        idempotencyKey: 'phone-rebind-missing-login',
      }),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' })
    expect(repository.phoneInputs).toHaveLength(1)

    const rebound = await service.bindWechatPhone({
      principal: accessPrincipal('wechat'),
      phoneCode: 'replacement-phone-code',
      loginCode: 'fresh-login-code',
      idempotencyKey: 'phone-rebind-success',
    })
    expect(rebound.maskedPhone).toBe('尾号 0000')
    expect(reauthenticationCodes).toEqual(['fresh-login-code'])
    expect(repository.phoneInputs[1]?.event.action).toBe('learner.phone.rebinding_verified')
  })

  it('rejects a bind when the active phone changes after authorization was checked', async () => {
    const repository = new FakeLearnerAccountRepository()
    const bindPhoneIdentity = repository.bindPhoneIdentity.bind(repository)
    repository.bindPhoneIdentity = async (input) => {
      repository.activePhoneDigest = 'concurrently-bound-phone'
      return bindPhoneIdentity(input)
    }
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatPhoneAdapter: {
        async resolvePhoneNumber() {
          return { e164PhoneNumber: '+8613812345678' }
        },
      },
    })

    await expect(
      service.bindWechatPhone({
        principal: accessPrincipal('wechat'),
        phoneCode: 'first-phone-code',
        idempotencyKey: 'phone-state-race',
      }),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' })
    expect(repository.phoneIdempotency).toHaveLength(0)
  })
})

describe('admin learner management', () => {
  const adminActor = { adminUserId: 'admin-1', role: 'admin' as const, requestId: 'request-admin' }

  it('enforces learner permissions at the service boundary', async () => {
    const service = createLearnerIdentityService({
      repository: new FakeLearnerAccountRepository(),
      subjectDigestKey,
    })

    await expect(
      service.listLearners({}, { adminUserId: 'editor-1', role: 'editor' }),
    ).rejects.toMatchObject({
      code: 'INSUFFICIENT_PERMISSION',
    })
    await expect(
      service.getLearnerDetail('account-1', { adminUserId: 'publisher-1', role: 'publisher' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PERMISSION' })
    await expect(service.listLearners({}, adminActor)).resolves.toMatchObject({ total: 1 })
  })

  it('batches activity summaries by account id only when a real reader is provided', async () => {
    const requestedAccountIds: string[][] = []
    const service = createLearnerIdentityService({
      repository: new FakeLearnerAccountRepository(),
      subjectDigestKey,
      activitySummaryReader: {
        async readByAccountIds(accountIds) {
          requestedAccountIds.push([...accountIds])
          return new Map([
            [
              'account-1',
              {
                accountId: 'account-1',
                currentWordbook: { id: 'wordbook-1', name: '核心词本' },
                completedWordCount: 42,
                favoriteCount: 7,
                lastLearnedAt: now,
              },
            ],
          ])
        },
      },
    })

    const result = await service.listLearners({}, adminActor)
    expect(requestedAccountIds).toEqual([['account-1']])
    expect(result.items[0]?.activitySummary).toMatchObject({
      accountId: 'account-1',
      completedWordCount: 42,
    })
  })

  it('requires an internal reason and suspends with immediate session revocation', async () => {
    const repository = new FakeLearnerAccountRepository()
    await repository.createClientSession({
      account: account(),
      channel: 'wechat',
      accessTokenDigest: 'digest-only',
      accessTokenExpiresAt: new Date(now.getTime() + 60_000),
      issuedAt: now,
    })
    const service = createLearnerIdentityService({ repository, subjectDigestKey, now: () => now })

    await expect(service.suspendLearner('account-1', '   ', adminActor)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    })
    await service.suspendLearner('account-1', '异常登录核查', adminActor)

    expect(repository.storedAccount).toMatchObject({ status: 'suspended', securityVersion: 2 })
    expect(repository.storedAccessSession?.session.revokedAt).toEqual(now)
    expect(repository.adminEvents[0]).toMatchObject({
      action: 'learner.account.suspended',
      internalReason: '异常登录核查',
      actorAdminUserId: 'admin-1',
    })
  })

  it('restores only suspended accounts and never bypasses closure pending', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.storedAccount = account('suspended')
    const service = createLearnerIdentityService({ repository, subjectDigestKey, now: () => now })

    await service.restoreLearner('account-1', '核查完成', adminActor)
    expect(repository.storedAccount).toMatchObject({ status: 'active', securityVersion: 2 })

    repository.storedAccount = account('closurePending')
    await expect(service.restoreLearner('account-1', '尝试恢复', adminActor)).rejects.toMatchObject(
      {
        code: 'INVALID_STATE',
      },
    )
  })

  it('revokes one or all sessions and keeps admin DTOs free of credentials', async () => {
    const repository = new FakeLearnerAccountRepository()
    await repository.createClientSession({
      account: account(),
      channel: 'qq',
      accessTokenDigest: 'secret-access-digest',
      accessTokenExpiresAt: new Date(now.getTime() + 60_000),
      issuedAt: now,
      refresh: {
        tokenDigest: 'secret-refresh-digest',
        idleExpiresAt: new Date(now.getTime() + 120_000),
        absoluteExpiresAt: new Date(now.getTime() + 180_000),
      },
    })
    const service = createLearnerIdentityService({ repository, subjectDigestKey, now: () => now })
    const detail = await service.getLearnerDetail('account-1', adminActor)
    expect(JSON.stringify(detail)).not.toMatch(/secret|digest|token|protected/iu)

    await service.revokeLearnerSession('account-1', 'session-1', '设备不再可信', adminActor)
    expect(repository.storedAccessSession?.session.revokedAt).toEqual(now)

    repository.storedAccessSession = {
      account: account(),
      session: { ...accessPrincipal().session, revokedAt: null },
      accessTokenExpiresAt: new Date(now.getTime() + 60_000),
      accessTokenRevokedAt: null,
    }
    repository.storedAccount = account()
    await service.revokeAllLearnerSessions('account-1', '账户安全处置', adminActor)
    expect(repository.storedAccount.securityVersion).toBe(2)
    expect(repository.adminEvents.at(-1)).toMatchObject({
      action: 'learner.sessions.revoked_all',
      internalReason: '账户安全处置',
    })
  })
})

describe('learner account closure', () => {
  it('starts a seven-day closure after fresh WeChat reauthentication and revokes sessions', async () => {
    const repository = new FakeLearnerAccountRepository()
    await repository.createClientSession({
      account: account(),
      channel: 'wechat',
      accessTokenDigest: 'old-access-digest',
      accessTokenExpiresAt: new Date(now.getTime() + 60_000),
      issuedAt: now,
    })
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      wechatAdapter: {
        async resolveIdentity(code) {
          expect(code).toBe('fresh-wechat-code')
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'wechat-user' }
        },
      },
    })

    const request = await createWechatClosure(service)

    expect(request).toMatchObject({
      priorStatus: 'active',
      status: 'pending',
      scheduledFor: new Date('2026-09-19T08:00:00.000Z'),
    })
    expect(repository.storedAccount).toMatchObject({
      status: 'closurePending',
      securityVersion: 2,
    })
    expect(repository.storedAccessSession?.session.revokedAt).toEqual(now)
    expect(repository.closureParticipantStates.map((state) => state.key)).toEqual([
      'learning-facts',
      'learner-identity',
    ])
  })

  it('requires explicit confirmation before consuming a reauthentication token', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'wechat-user' }
        },
      },
    })
    const reauth = await service.loginWithWechat('fresh-wechat-code', 'accountClosure')
    if (reauth.purpose !== 'accountClosure') throw new Error('expected closure reauth credential')

    await expect(
      service.initiateClosure({
        closureReauthToken: reauth.closureReauthToken,
        confirmed: false,
        idempotencyKey: 'unconfirmed-closure',
      }),
    ).rejects.toMatchObject({ code: 'CLOSURE_INVALID' })
    expect(repository.activeClosure).toBeNull()
    expect(repository.actionTokenInputs).toHaveLength(1)
  })

  it('returns a ten-minute action token and requires a new login after active cancels', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence('closure-reauth-token', 'closure-action-token'),
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'wechat-user' }
        },
      },
    })
    await createWechatClosure(service)

    const reauthenticated = await service.loginWithWechat('fresh-wechat-code')
    expect(reauthenticated).toMatchObject({
      purpose: 'closureAction',
      closureActionToken: 'closure-action-token',
      expiresAt: new Date('2026-09-12T08:10:00.000Z'),
    })
    if (reauthenticated.purpose !== 'closureAction') {
      throw new Error('expected closure action credential')
    }
    const cancelInput = {
      closureRequestId: reauthenticated.closureRequestId,
      closureActionToken: reauthenticated.closureActionToken,
      idempotencyKey: 'cancel-active-closure',
    }
    const cancelled = await service.cancelClosure(cancelInput)
    expect(cancelled).toEqual({
      priorStatus: 'active',
      closureRequestId: repository.activeClosure?.id,
      account: repository.storedAccount,
    })
    expect(repository.sessionInputs).toHaveLength(0)
    repository.storedActionTokens.clear()
    await expect(service.cancelClosure(cancelInput)).resolves.toEqual(cancelled)
  })

  it('does not issue a cancellation credential once the waiting period has ended', async () => {
    let currentTime = now
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => currentTime,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'wechat-user' }
        },
      },
    })
    await createWechatClosure(service)
    currentTime = new Date(now.getTime() + 7 * 24 * 60 * 60_000)

    await expect(service.loginWithWechat('fresh-wechat-code')).rejects.toMatchObject({
      code: 'CLOSURE_INVALID',
    })
    expect(repository.actionTokenInputs).toHaveLength(1)
    expect(repository.actionTokenInputs[0]?.purpose).toBe('closureReauth')
  })

  it('restores the prior suspended state without issuing an ordinary session', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.storedAccount = account('suspended')
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence(
        'suspended-closure-reauth',
        'suspended-closure-action',
      ),
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat', providerAppId: 'wx-app', providerSubject: 'wechat-user' }
        },
      },
    })
    await createWechatClosure(service)
    const reauthenticated = await service.loginWithWechat('fresh-wechat-code')
    if (reauthenticated.purpose !== 'closureAction') {
      throw new Error('expected closure action credential')
    }

    const cancelled = await service.cancelClosure({
      closureRequestId: reauthenticated.closureRequestId,
      closureActionToken: reauthenticated.closureActionToken,
      idempotencyKey: 'cancel-suspended-closure',
    })
    expect(cancelled).toMatchObject({
      priorStatus: 'suspended',
      account: { status: 'suspended' },
    })
    expect(repository.sessionInputs).toHaveLength(0)
  })

  it('replays the QQ closure command without consuming the token twice', async () => {
    const repository = new FakeLearnerAccountRepository()
    const service = createLearnerIdentityService({
      repository,
      subjectDigestKey,
      now: () => now,
      createOpaqueCredential: credentialSequence(
        'closure-oauth-state',
        'closure-handoff',
        'closure-reauth',
      ),
      qqAdapter: {
        async resolveIdentity() {
          return { provider: 'qq', providerAppId: 'qq-app', providerSubject: 'qq-user' }
        },
      },
    })
    const verifier = 'a'.repeat(43)
    const started = await service.beginQqOAuth({
      purpose: 'accountClosure',
      codeChallenge: requiredPkceChallenge(verifier),
      callbackContext: 'closure-callback',
    })
    const callback = await service.completeQqOAuthCallback({
      state: started.state,
      authorizationCode: 'qq-code',
      callbackContext: 'closure-callback',
    })
    const reauth = await service.exchangeQqHandoff(callback.handoffCode, verifier)
    if (reauth.purpose !== 'accountClosure') throw new Error('expected closure reauth')

    const closureInput = {
      closureReauthToken: reauth.closureReauthToken,
      confirmed: true as const,
      idempotencyKey: 'qq-closure-request',
    }
    const first = await service.initiateClosure(closureInput)
    repository.storedActionTokens.clear()
    await expect(service.initiateClosure(closureInput)).resolves.toEqual(first)
    await expect(
      service.initiateClosure({ ...closureInput, idempotencyKey: 'different-command-key' }),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' })
  })

  it('defers finalization until Learning Facts participates, then completes idempotently', async () => {
    let currentTime = now
    const repository = new FakeLearnerAccountRepository()
    const baseDependencies = {
      repository,
      subjectDigestKey,
      now: () => currentTime,
      wechatAdapter: {
        async resolveIdentity() {
          return { provider: 'wechat' as const, providerAppId: 'wx-app', providerSubject: 'user' }
        },
      },
    }
    const serviceWithoutLearningFacts = createLearnerIdentityService(baseDependencies)
    await createWechatClosure(serviceWithoutLearningFacts, 'fresh-code')
    currentTime = new Date(now.getTime() + 7 * 24 * 60 * 60_000)

    await expect(serviceWithoutLearningFacts.finalizeDueClosures()).resolves.toEqual({
      completed: 0,
      deferred: 1,
    })
    expect(repository.storedAccount?.status).toBe('closurePending')

    const participantCalls: Array<{ closureRequestId: string; accountId: string }> = []
    const serviceWithLearningFacts = createLearnerIdentityService({
      ...baseDependencies,
      closureParticipants: [
        {
          key: 'learning-facts',
          async finalize(input) {
            participantCalls.push(input)
          },
        },
      ],
    })
    currentTime = new Date(currentTime.getTime() + 60_001)
    await expect(serviceWithLearningFacts.finalizeDueClosures()).resolves.toEqual({
      completed: 1,
      deferred: 0,
    })
    expect(participantCalls).toEqual([{ closureRequestId: 'closure-1', accountId: 'account-1' }])
    expect(repository.storedAccount).toMatchObject({
      status: 'closed',
      nickname: null,
      avatarPresetId: null,
    })
    await expect(serviceWithLearningFacts.finalizeDueClosures()).resolves.toEqual({
      completed: 0,
      deferred: 0,
    })
  })

  it('delegates the retention cutoff without treating UI masking as cleanup', async () => {
    const repository = new FakeLearnerAccountRepository()
    repository.pruneResult = 6
    const service = createLearnerIdentityService({ repository, subjectDigestKey })
    const cutoff = new Date('2026-03-12T08:00:00.000Z')
    await expect(service.pruneExpiredLearnerIdentityRecords(cutoff)).resolves.toBe(6)
  })
})
