import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm'
import { db } from '@/db/client'
import {
  learnerAccessTokens,
  learnerAccounts,
  learnerActionTokens,
  learnerClientSessions,
  learnerClosureParticipantStates,
  learnerClosureRequests,
  learnerExternalIdentities,
  learnerHandoffCodes,
  learnerIdempotencyKeys,
  learnerIdentityEvents,
  learnerOAuthTransactions,
  learnerProfiles,
  learnerRefreshTokenHistory,
} from '@/db/schema/learner-identity'
import { learningEvents } from '@/db/schema/learning-facts'
import { shareChallenges } from '@/db/schema/share-challenges'
import type { AcquisitionSource } from '@/modules/learner-identity/acquisition'
import type {
  AdminLearnerDetail,
  AdminLearnerDevice,
  AdminLearnerEvent,
  AdminLearnerListItem,
  ClientChannel,
  ClientContext,
  ClientSessionSummary,
  LearnerAccount,
  LearnerAccountStatus,
  LearnerActivityFilter,
  LearnerClosureRequest,
  LoginIdentityProvider,
  QqOAuthPurpose,
} from '@/modules/learner-identity/contracts'
import type { NetworkRegion } from '@/modules/learner-identity/network-region'
import type { LearnerProfileSeed } from '@/modules/learner-identity/profile'
import { grantAccountWelcome } from '@/modules/learning-rewards/badge-grants'

type StoredLearnerStatus = (typeof learnerAccounts.$inferSelect)['status']

const domainStatusByStoredStatus: Record<StoredLearnerStatus, LearnerAccountStatus> = {
  active: 'active',
  suspended: 'suspended',
  closure_pending: 'closurePending',
  closed: 'closed',
}

const storedStatusByDomainStatus: Record<LearnerAccountStatus, StoredLearnerStatus> = {
  active: 'active',
  suspended: 'suspended',
  closurePending: 'closure_pending',
  closed: 'closed',
}

type AccountProjection = {
  account: typeof learnerAccounts.$inferSelect
  profile: typeof learnerProfiles.$inferSelect | null
}

function mapAccount(row: AccountProjection): LearnerAccount {
  return {
    id: row.account.id,
    status: domainStatusByStoredStatus[row.account.status],
    securityVersion: row.account.securityVersion,
    nickname: row.profile?.nickname ?? null,
    avatarPresetId: row.profile?.avatarPresetId ?? null,
    customAvatarId: row.profile?.customAvatarId ?? null,
    lastAuthenticatedAt: row.account.lastAuthenticatedAt,
    suspendedAt: row.account.suspendedAt,
    closurePendingAt: row.account.closurePendingAt,
    closedAt: row.account.closedAt,
    createdAt: row.account.createdAt,
    updatedAt: row.account.updatedAt,
  }
}

export type ResolveStoredProviderAccountInput = {
  provider: LoginIdentityProvider
  providerAppId: string
  providerSubjectDigest: string
  profileSeed: LearnerProfileSeed
  authenticatedAt: Date
  acquisition?: AcquisitionSource | null
}

export type CreateClientSessionInput = {
  account: LearnerAccount
  channel: ClientChannel
  client?: ClientContext
  networkRegion?: NetworkRegion | null
  accessTokenDigest: string
  accessTokenExpiresAt: Date
  issuedAt: Date
  event?: LearnerEventInput
  refresh?: {
    tokenDigest: string
    idleExpiresAt: Date
    absoluteExpiresAt: Date
  }
}

export type StoredAccessSession = {
  account: LearnerAccount
  session: ClientSessionSummary
  accessTokenExpiresAt: Date
  accessTokenRevokedAt: Date | null
}

export type StoredOAuthTransaction = {
  id: string
  purpose: QqOAuthPurpose
  accountId: string | null
  codeChallenge: string
  callbackContext: string
  expiresAt: Date
}

export type StoredHandoff = StoredOAuthTransaction & {
  handoffId: string
}

export type ClaimOAuthTransactionResult =
  | { status: 'claimed'; transaction: StoredOAuthTransaction }
  | { status: 'invalid' }
  | { status: 'expired' }
  | { status: 'replayed' }

export type ConsumeHandoffResult =
  | { status: 'consumed'; handoff: StoredHandoff }
  | { status: 'invalid' }
  | { status: 'expired' }
  | { status: 'replayed' }

export type StoredRefreshCredential = {
  account: LearnerAccount
  session: ClientSessionSummary
  currentRefreshTokenDigest: string
  refreshRotation: number
  refreshIdleExpiresAt: Date
  refreshAbsoluteExpiresAt: Date
  source: 'current' | 'history'
  replacementRotation: number | null
  graceExpiresAt: Date | null
}

export type RotateRefreshSessionInput = {
  sessionId: string
  expectedCurrentDigest: string
  nextRefreshTokenDigest: string
  nextRotation: number
  nextIdleExpiresAt: Date
  accessTokenDigest: string
  accessTokenExpiresAt: Date
  rotatedAt: Date
  graceExpiresAt: Date
  event?: LearnerEventInput
}

export type LearnerIdentitySummary = {
  loginProviders: LoginIdentityProvider[]
  maskedPhone: string | null
}

export type LearnerEventInput = {
  accountId: string | null
  actor: 'learner' | 'admin' | 'system'
  actorAdminUserId?: string
  action: string
  sessionId?: string
  internalReason?: string
  requestId?: string
  ipAddress?: string | null
  occurredAt: Date
  retainUntil: Date
}

export type StoredActionToken = {
  accountId: string
  purpose: 'closureReauth' | 'closureCancel'
  closureRequestId: string | null
  channel: ClientChannel | null
  priorStatus: 'active' | 'suspended' | null
  expiresAt: Date
  consumedAt: Date | null
}

export type InitiateClosureMutationResult =
  | { status: 'applied' | 'replayed'; request: LearnerClosureRequest }
  | { status: 'idempotencyConflict' }
  | { status: 'invalid' }

export type CancelClosureMutationResult =
  | {
      status: 'applied' | 'replayed'
      request: LearnerClosureRequest
      account: LearnerAccount
    }
  | { status: 'idempotencyConflict' }
  | { status: 'invalid' }

export type ClaimedClosureRequest = {
  request: LearnerClosureRequest
  participants: Array<{ key: string; completedAt: Date | null }>
}

export type BindPhoneIdentityInput = {
  accountId: string
  phoneDigest: string
  authorizedPreviousPhoneDigest: string | null
  protectedPhone: string
  subjectHint: string
  idempotencyKeyDigest: string
  requestDigest: string
  response: Record<string, unknown>
  expiresAt: Date
  changedAt: Date
  event: LearnerEventInput
}

export type StoredLearnerIdempotencyRecord = {
  requestDigest: string
  response: Record<string, unknown> | null
  expiresAt: Date
}

export type StoredLearnerIdempotencyRecordWithAccount = StoredLearnerIdempotencyRecord & {
  accountId: string
}

export type AdminLearnerPageRows = {
  items: AdminLearnerListItem[]
  total: number
  page: number
  pageSize: number
}

export interface LearnerAccountRepository {
  resolveOrCreateProviderAccount(
    input: ResolveStoredProviderAccountInput,
  ): Promise<{ account: LearnerAccount; created: boolean }>
  findAccount(accountId: string): Promise<LearnerAccount | null>
  findProviderAccount(input: {
    provider: LoginIdentityProvider
    providerAppId: string
    providerSubjectDigest: string
  }): Promise<LearnerAccount | null>
  createClientSession(input: CreateClientSessionInput): Promise<ClientSessionSummary>
  findAccessSessionByDigest(tokenDigest: string): Promise<StoredAccessSession | null>
  touchAccessSession(sessionId: string, tokenDigest: string, usedAt: Date): Promise<void>
  revokeClientSession(
    sessionId: string,
    revokedAt: Date,
    reasonCode: string,
    event?: LearnerEventInput,
  ): Promise<void>
  createOAuthTransaction(input: {
    purpose: QqOAuthPurpose
    accountId: string | null
    stateDigest: string
    codeChallenge: string
    callbackContext: string
    expiresAt: Date
    createdAt: Date
  }): Promise<void>
  claimOAuthTransaction(input: {
    stateDigest: string
    callbackContext: string
    claimedAt: Date
  }): Promise<ClaimOAuthTransactionResult>
  completeOAuthTransaction(input: {
    transactionId: string
    accountId: string
    handoffCodeDigest: string
    handoffExpiresAt: Date
    completedAt: Date
  }): Promise<void>
  consumeHandoffCode(codeDigest: string, consumedAt: Date): Promise<ConsumeHandoffResult>
  createActionToken(input: {
    accountId: string
    purpose: 'closureReauth' | 'closureCancel'
    closureRequestId?: string
    channel?: ClientChannel
    tokenDigest: string
    expiresAt: Date
    createdAt: Date
    event?: LearnerEventInput
  }): Promise<void>
  findRefreshCredential(tokenDigest: string): Promise<StoredRefreshCredential | null>
  rotateRefreshSession(input: RotateRefreshSessionInput): Promise<boolean>
  getIdentitySummary(accountId: string): Promise<LearnerIdentitySummary>
  getActivePhoneDigest(accountId: string): Promise<string | null>
  getIdempotencyRecord(input: {
    accountId: string
    operation: string
    keyDigest: string
  }): Promise<StoredLearnerIdempotencyRecord | null>
  findIdempotencyRecordByRequest(input: {
    operation: string
    keyDigest: string
    requestDigest: string
    now: Date
  }): Promise<StoredLearnerIdempotencyRecordWithAccount | null>
  updateNickname(input: {
    accountId: string
    nickname: string
    idempotencyKeyDigest: string
    requestDigest: string
    expiresAt: Date
    updatedAt: Date
    event: LearnerEventInput
  }): Promise<'updated' | 'replayed' | 'conflict'>
  bindPhoneIdentity(
    input: BindPhoneIdentityInput,
  ): Promise<
    | 'bound'
    | 'unchanged'
    | 'replayed'
    | 'phoneConflict'
    | 'phoneStateChanged'
    | 'idempotencyConflict'
  >
  appendLearnerEvent(input: LearnerEventInput): Promise<void>
  listAdminLearners(input: {
    query?: string
    status?: LearnerAccountStatus
    createdFrom?: Date
    createdBefore?: Date
    activity?: LearnerActivityFilter
    page: number
    pageSize: number
  }): Promise<AdminLearnerPageRows>
  getAdminLearnerDetail(accountId: string): Promise<AdminLearnerDetailRepositoryResult | null>
  transitionAccountStatus(input: {
    accountId: string
    from: LearnerAccountStatus
    to: LearnerAccountStatus
    changedAt: Date
    event: LearnerEventInput
  }): Promise<boolean>
  revokeAccountSessions(input: {
    accountId: string
    sessionId?: string
    revokedAt: Date
    reasonCode: string
    event: LearnerEventInput
    bumpSecurityVersion: boolean
  }): Promise<boolean>
  findActiveClosureRequest(accountId: string): Promise<LearnerClosureRequest | null>
  findActionToken(tokenDigest: string): Promise<StoredActionToken | null>
  initiateClosure(input: {
    accountId: string
    expectedStatus: 'active' | 'suspended'
    reauthTokenDigest: string
    idempotencyKeyDigest: string
    requestDigest: string
    idempotencyExpiresAt: Date
    requestedAt: Date
    scheduledFor: Date
    participantKeys: readonly string[]
    event: LearnerEventInput
  }): Promise<InitiateClosureMutationResult>
  cancelClosure(input: {
    accountId: string
    closureRequestId: string
    actionTokenDigest: string
    idempotencyKeyDigest: string
    requestDigest: string
    idempotencyExpiresAt: Date
    cancelledAt: Date
    event: LearnerEventInput
  }): Promise<CancelClosureMutationResult>
  claimDueClosure(now: Date): Promise<ClaimedClosureRequest | null>
  markClosureParticipantCompleted(requestId: string, key: string, completedAt: Date): Promise<void>
  recordClosureParticipantFailure(
    requestId: string,
    key: string,
    failureCode: string,
    retryAt: Date,
  ): Promise<void>
  finalizeIdentityClosure(requestId: string, closedAt: Date): Promise<boolean>
  pruneExpiredRecords(cutoff: Date): Promise<number>
}

type AdminLearnerDetailRepositoryResult = Omit<AdminLearnerDetail, 'activitySummary'>

async function selectAccountById(
  handle: Pick<typeof db, 'select'>,
  accountId: string,
): Promise<LearnerAccount | null> {
  const [row] = await handle
    .select({ account: learnerAccounts, profile: learnerProfiles })
    .from(learnerAccounts)
    .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
    .where(eq(learnerAccounts.id, accountId))
    .limit(1)
  return row ? mapAccount(row) : null
}

async function selectIdentitySummary(accountId: string): Promise<LearnerIdentitySummary> {
  const rows = await db
    .select({
      provider: learnerExternalIdentities.provider,
      subjectHint: learnerExternalIdentities.subjectHint,
    })
    .from(learnerExternalIdentities)
    .where(
      and(
        eq(learnerExternalIdentities.accountId, accountId),
        isNull(learnerExternalIdentities.inactiveAt),
      ),
    )
  return {
    loginProviders: rows
      .map((row) => row.provider)
      .filter((provider): provider is LoginIdentityProvider => provider !== 'phone'),
    maskedPhone: rows.find((row) => row.provider === 'phone')?.subjectHint ?? null,
  }
}

function sessionNetworkRegion(
  session: typeof learnerClientSessions.$inferSelect,
): NetworkRegion | null {
  return session.networkCountry || session.networkProvince || session.networkCity
    ? {
        country: session.networkCountry,
        province: session.networkProvince,
        city: session.networkCity,
      }
    : null
}

function latestDevice(
  session: typeof learnerClientSessions.$inferSelect | undefined,
): AdminLearnerDevice | null {
  if (!session) return null
  return {
    client: mapClientSession(session).client,
    networkRegion: sessionNetworkRegion(session),
    lastUsedAt: session.lastUsedAt,
  }
}

/** Mirrors the activity summary: answered, revealed or skipped questions count as learning. */
function learningActivityCondition(activity: LearnerActivityFilter) {
  const learnedSince = (interval: string | null) => sql`exists (
    select 1 from ${learningEvents}
    where ${learningEvents.accountId} = ${learnerAccounts.id}
      and ${learningEvents.type} in ('answer', 'reveal', 'skip')
      ${interval ? sql`and ${learningEvents.occurredAt} >= now() - ${interval}::interval` : sql``}
  )`
  if (activity === 'active7d') return learnedSince('7 days')
  if (activity === 'inactive30d')
    return and(learnedSince(null), sql`not ${learnedSince('30 days')}`)
  return sql`not ${learnedSince(null)}`
}

function mapClientSession(
  session: typeof learnerClientSessions.$inferSelect,
): ClientSessionSummary {
  const client =
    session.clientInstanceId &&
    session.clientRuntime &&
    session.clientPlatform &&
    session.clientVersion
      ? {
          instanceId: session.clientInstanceId,
          runtime: session.clientRuntime,
          platform: session.clientPlatform,
          appVersion: session.clientVersion,
        }
      : null
  return {
    id: session.id,
    accountId: session.accountId,
    channel: session.channel,
    familyId: session.familyId,
    securityVersion: session.securityVersion,
    client,
    issuedAt: session.issuedAt,
    lastUsedAt: session.lastUsedAt,
    revokedAt: session.revokedAt,
  }
}

export function eventValues(input: LearnerEventInput): typeof learnerIdentityEvents.$inferInsert {
  return {
    accountId: input.accountId,
    actor: input.actor,
    actorAdminUserId: input.actorAdminUserId,
    action: input.action,
    sessionId: input.sessionId,
    internalReason: input.internalReason,
    requestId: input.requestId,
    ipAddress: input.ipAddress ?? null,
    occurredAt: input.occurredAt,
    retainUntil: input.retainUntil,
  }
}

class PhoneIdentityConflict extends Error {}
class PhoneIdentityStateChanged extends Error {}
class ClosureMutationConflict extends Error {}

const closureFinalizationLeaseMs = 5 * 60_000

function mapClosureRequest(
  request: typeof learnerClosureRequests.$inferSelect,
): LearnerClosureRequest {
  return {
    id: request.id,
    accountId: request.accountId,
    priorStatus: request.priorStatus,
    status: request.status,
    requestedAt: request.requestedAt,
    scheduledFor: request.scheduledFor,
    cancelledAt: request.cancelledAt,
    completedAt: request.completedAt,
  }
}

const storedOAuthPurposeByDomain = {
  login: 'login',
  accountClosure: 'account_closure',
} as const

const domainOAuthPurposeByStored = {
  login: 'login',
  account_closure: 'accountClosure',
} as const

export function createDrizzleLearnerAccountRepository(): LearnerAccountRepository {
  return {
    async findAccount(accountId) {
      return selectAccountById(db, accountId)
    },

    async findProviderAccount(input) {
      const [identity] = await db
        .select({ accountId: learnerExternalIdentities.accountId })
        .from(learnerExternalIdentities)
        .where(
          and(
            eq(learnerExternalIdentities.provider, input.provider),
            eq(learnerExternalIdentities.providerAppId, input.providerAppId),
            eq(learnerExternalIdentities.providerSubjectDigest, input.providerSubjectDigest),
            isNull(learnerExternalIdentities.inactiveAt),
          ),
        )
        .limit(1)
      return identity ? selectAccountById(db, identity.accountId) : null
    },

    async resolveOrCreateProviderAccount(input) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ accountId: learnerExternalIdentities.accountId })
          .from(learnerExternalIdentities)
          .where(
            and(
              eq(learnerExternalIdentities.provider, input.provider),
              eq(learnerExternalIdentities.providerAppId, input.providerAppId),
              eq(learnerExternalIdentities.providerSubjectDigest, input.providerSubjectDigest),
              isNull(learnerExternalIdentities.inactiveAt),
            ),
          )
          .limit(1)

        if (existing) {
          await tx
            .update(learnerAccounts)
            .set({ lastAuthenticatedAt: input.authenticatedAt, updatedAt: input.authenticatedAt })
            .where(eq(learnerAccounts.id, existing.accountId))
          const account = await selectAccountById(tx, existing.accountId)
          if (!account) throw new Error('Resolved learner account is missing')
          return { account, created: false }
        }

        // An unknown share token is dropped like any other unusable launch value (ADR 0103).
        const shareToken = input.acquisition?.shareToken ?? null
        const [shareChallenge] = shareToken
          ? await tx
              .select({ id: shareChallenges.id })
              .from(shareChallenges)
              .where(eq(shareChallenges.token, shareToken))
              .limit(1)
          : []
        const [createdAccount] = await tx
          .insert(learnerAccounts)
          .values({
            lastAuthenticatedAt: input.authenticatedAt,
            goalOnboarding: 'required',
            acquisitionScene: input.acquisition?.scene ?? null,
            acquisitionChannel: input.acquisition?.channel ?? null,
            acquisitionShareChallengeId: shareChallenge?.id ?? null,
          })
          .returning({ id: learnerAccounts.id })
        if (!createdAccount) throw new Error('Learner account creation failed')

        await tx.insert(learnerProfiles).values({
          accountId: createdAccount.id,
          nickname: input.profileSeed.nickname,
          avatarPresetId: input.profileSeed.avatarPresetId,
        })

        const [createdIdentity] = await tx
          .insert(learnerExternalIdentities)
          .values({
            accountId: createdAccount.id,
            provider: input.provider,
            providerAppId: input.providerAppId,
            providerSubjectDigest: input.providerSubjectDigest,
            activeAt: input.authenticatedAt,
          })
          .onConflictDoNothing()
          .returning({ id: learnerExternalIdentities.id })

        if (createdIdentity) {
          const account = await selectAccountById(tx, createdAccount.id)
          if (!account) throw new Error('Created learner account is missing')
          await grantAccountWelcome(tx, account.id, account.createdAt)
          return { account, created: true }
        }

        await tx.delete(learnerAccounts).where(eq(learnerAccounts.id, createdAccount.id))
        const [winner] = await tx
          .select({ accountId: learnerExternalIdentities.accountId })
          .from(learnerExternalIdentities)
          .where(
            and(
              eq(learnerExternalIdentities.provider, input.provider),
              eq(learnerExternalIdentities.providerAppId, input.providerAppId),
              eq(learnerExternalIdentities.providerSubjectDigest, input.providerSubjectDigest),
              isNull(learnerExternalIdentities.inactiveAt),
            ),
          )
          .limit(1)
        if (!winner) throw new Error('Concurrent learner identity resolution failed')
        const account = await selectAccountById(tx, winner.accountId)
        if (!account) throw new Error('Concurrent learner account is missing')
        return { account, created: false }
      })
    },

    async createClientSession(input) {
      return db.transaction(async (tx) => {
        if (input.client) {
          await tx
            .select({ id: learnerAccounts.id })
            .from(learnerAccounts)
            .where(eq(learnerAccounts.id, input.account.id))
            .for('update')

          const replacedSessions = await tx
            .select({ id: learnerClientSessions.id })
            .from(learnerClientSessions)
            .where(
              and(
                eq(learnerClientSessions.accountId, input.account.id),
                eq(learnerClientSessions.channel, input.channel),
                eq(learnerClientSessions.clientInstanceId, input.client.instanceId),
                isNull(learnerClientSessions.revokedAt),
              ),
            )
          const replacedSessionIds = replacedSessions.map((session) => session.id)
          if (replacedSessionIds.length > 0) {
            await tx
              .update(learnerClientSessions)
              .set({
                revokedAt: input.issuedAt,
                revokeReasonCode: 'replaced_by_client_instance_login',
              })
              .where(inArray(learnerClientSessions.id, replacedSessionIds))
            await tx
              .update(learnerAccessTokens)
              .set({ revokedAt: input.issuedAt })
              .where(
                and(
                  inArray(learnerAccessTokens.sessionId, replacedSessionIds),
                  isNull(learnerAccessTokens.revokedAt),
                ),
              )
          }
        }

        const [session] = await tx
          .insert(learnerClientSessions)
          .values({
            accountId: input.account.id,
            channel: input.channel,
            clientInstanceId: input.client?.instanceId ?? null,
            clientRuntime: input.client?.runtime ?? null,
            clientPlatform: input.client?.platform ?? null,
            clientVersion: input.client?.appVersion ?? null,
            networkCountry: input.networkRegion?.country ?? null,
            networkProvince: input.networkRegion?.province ?? null,
            networkCity: input.networkRegion?.city ?? null,
            securityVersion: input.account.securityVersion,
            currentRefreshTokenDigest: input.refresh?.tokenDigest ?? null,
            refreshIdleExpiresAt: input.refresh?.idleExpiresAt ?? null,
            refreshAbsoluteExpiresAt: input.refresh?.absoluteExpiresAt ?? null,
            issuedAt: input.issuedAt,
            lastUsedAt: input.issuedAt,
          })
          .returning()
        if (!session) throw new Error('Learner client session creation failed')
        await tx.insert(learnerAccessTokens).values({
          sessionId: session.id,
          tokenDigest: input.accessTokenDigest,
          expiresAt: input.accessTokenExpiresAt,
          issuedAt: input.issuedAt,
        })
        if (input.event) {
          await tx
            .insert(learnerIdentityEvents)
            .values({ ...eventValues(input.event), sessionId: session.id })
        }
        return mapClientSession(session)
      })
    },

    async findAccessSessionByDigest(tokenDigest) {
      const [row] = await db
        .select({
          account: learnerAccounts,
          profile: learnerProfiles,
          session: learnerClientSessions,
          accessTokenExpiresAt: learnerAccessTokens.expiresAt,
          accessTokenRevokedAt: learnerAccessTokens.revokedAt,
        })
        .from(learnerAccessTokens)
        .innerJoin(
          learnerClientSessions,
          eq(learnerClientSessions.id, learnerAccessTokens.sessionId),
        )
        .innerJoin(learnerAccounts, eq(learnerAccounts.id, learnerClientSessions.accountId))
        .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
        .where(eq(learnerAccessTokens.tokenDigest, tokenDigest))
        .limit(1)
      if (!row) return null
      return {
        account: mapAccount({ account: row.account, profile: row.profile }),
        session: mapClientSession(row.session),
        accessTokenExpiresAt: row.accessTokenExpiresAt,
        accessTokenRevokedAt: row.accessTokenRevokedAt,
      }
    },

    async touchAccessSession(sessionId, tokenDigest, usedAt) {
      await db.transaction(async (tx) => {
        await tx
          .update(learnerClientSessions)
          .set({ lastUsedAt: usedAt })
          .where(eq(learnerClientSessions.id, sessionId))
        await tx
          .update(learnerAccessTokens)
          .set({ lastUsedAt: usedAt })
          .where(eq(learnerAccessTokens.tokenDigest, tokenDigest))
      })
    },

    async revokeClientSession(sessionId, revokedAt, reasonCode, event) {
      await db.transaction(async (tx) => {
        await tx
          .update(learnerClientSessions)
          .set({ revokedAt, revokeReasonCode: reasonCode })
          .where(
            and(eq(learnerClientSessions.id, sessionId), isNull(learnerClientSessions.revokedAt)),
          )
        if (event) {
          await tx.insert(learnerIdentityEvents).values({ ...eventValues(event), sessionId })
        }
        await tx
          .update(learnerAccessTokens)
          .set({ revokedAt })
          .where(
            and(
              eq(learnerAccessTokens.sessionId, sessionId),
              isNull(learnerAccessTokens.revokedAt),
            ),
          )
      })
    },

    async createOAuthTransaction(input) {
      await db.insert(learnerOAuthTransactions).values({
        purpose: storedOAuthPurposeByDomain[input.purpose],
        accountId: input.accountId,
        stateDigest: input.stateDigest,
        codeChallenge: input.codeChallenge,
        callbackContext: input.callbackContext,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      })
    },

    async claimOAuthTransaction(input) {
      const [transaction] = await db
        .update(learnerOAuthTransactions)
        .set({ status: 'processing', claimedAt: input.claimedAt })
        .where(
          and(
            eq(learnerOAuthTransactions.stateDigest, input.stateDigest),
            eq(learnerOAuthTransactions.callbackContext, input.callbackContext),
            eq(learnerOAuthTransactions.status, 'pending'),
            gt(learnerOAuthTransactions.expiresAt, input.claimedAt),
          ),
        )
        .returning()
      if (transaction) {
        return {
          status: 'claimed' as const,
          transaction: {
            id: transaction.id,
            purpose: domainOAuthPurposeByStored[transaction.purpose],
            accountId: transaction.accountId,
            codeChallenge: transaction.codeChallenge,
            callbackContext: transaction.callbackContext,
            expiresAt: transaction.expiresAt,
          },
        }
      }
      const [existing] = await db
        .select({
          status: learnerOAuthTransactions.status,
          callbackContext: learnerOAuthTransactions.callbackContext,
          expiresAt: learnerOAuthTransactions.expiresAt,
        })
        .from(learnerOAuthTransactions)
        .where(eq(learnerOAuthTransactions.stateDigest, input.stateDigest))
        .limit(1)
      if (!existing || existing.callbackContext !== input.callbackContext) {
        return { status: 'invalid' as const }
      }
      if (existing.expiresAt.getTime() <= input.claimedAt.getTime()) {
        return { status: 'expired' as const }
      }
      return { status: 'replayed' as const }
    },

    async completeOAuthTransaction(input) {
      await db.transaction(async (tx) => {
        const [transaction] = await tx
          .update(learnerOAuthTransactions)
          .set({ status: 'completed', completedAt: input.completedAt })
          .where(
            and(
              eq(learnerOAuthTransactions.id, input.transactionId),
              eq(learnerOAuthTransactions.status, 'processing'),
            ),
          )
          .returning({ purpose: learnerOAuthTransactions.purpose })
        if (!transaction) throw new Error('OAuth transaction is no longer claimable')
        await tx.insert(learnerHandoffCodes).values({
          transactionId: input.transactionId,
          accountId: input.accountId,
          purpose: transaction.purpose,
          codeDigest: input.handoffCodeDigest,
          expiresAt: input.handoffExpiresAt,
          createdAt: input.completedAt,
        })
      })
    },

    async consumeHandoffCode(codeDigest, consumedAt) {
      return db.transaction(async (tx) => {
        const [handoff] = await tx
          .update(learnerHandoffCodes)
          .set({ consumedAt })
          .where(
            and(
              eq(learnerHandoffCodes.codeDigest, codeDigest),
              isNull(learnerHandoffCodes.consumedAt),
              gt(learnerHandoffCodes.expiresAt, consumedAt),
            ),
          )
          .returning()
        if (!handoff) {
          const [existing] = await tx
            .select({
              consumedAt: learnerHandoffCodes.consumedAt,
              expiresAt: learnerHandoffCodes.expiresAt,
            })
            .from(learnerHandoffCodes)
            .where(eq(learnerHandoffCodes.codeDigest, codeDigest))
            .limit(1)
          if (!existing) return { status: 'invalid' as const }
          if (existing.expiresAt.getTime() <= consumedAt.getTime()) {
            return { status: 'expired' as const }
          }
          return { status: 'replayed' as const }
        }
        const [transaction] = await tx
          .select()
          .from(learnerOAuthTransactions)
          .where(eq(learnerOAuthTransactions.id, handoff.transactionId))
          .limit(1)
        if (!transaction) return { status: 'invalid' as const }
        return {
          status: 'consumed' as const,
          handoff: {
            handoffId: handoff.id,
            id: transaction.id,
            purpose: domainOAuthPurposeByStored[transaction.purpose],
            accountId: handoff.accountId,
            codeChallenge: transaction.codeChallenge,
            callbackContext: transaction.callbackContext,
            expiresAt: handoff.expiresAt,
          },
        }
      })
    },

    async createActionToken(input) {
      await db.transaction(async (tx) => {
        await tx.insert(learnerActionTokens).values({
          accountId: input.accountId,
          purpose: input.purpose === 'closureReauth' ? 'closure_reauth' : 'closure_cancel',
          closureRequestId: input.closureRequestId,
          channel: input.channel,
          tokenDigest: input.tokenDigest,
          expiresAt: input.expiresAt,
          createdAt: input.createdAt,
        })
        if (input.event) await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
      })
    },

    async findRefreshCredential(tokenDigest) {
      const baseSelection = {
        account: learnerAccounts,
        profile: learnerProfiles,
        session: learnerClientSessions,
      }
      const [current] = await db
        .select(baseSelection)
        .from(learnerClientSessions)
        .innerJoin(learnerAccounts, eq(learnerAccounts.id, learnerClientSessions.accountId))
        .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
        .where(eq(learnerClientSessions.currentRefreshTokenDigest, tokenDigest))
        .limit(1)
      const [historical] = current
        ? []
        : await db
            .select({ ...baseSelection, history: learnerRefreshTokenHistory })
            .from(learnerRefreshTokenHistory)
            .innerJoin(
              learnerClientSessions,
              eq(learnerClientSessions.id, learnerRefreshTokenHistory.sessionId),
            )
            .innerJoin(learnerAccounts, eq(learnerAccounts.id, learnerClientSessions.accountId))
            .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
            .where(eq(learnerRefreshTokenHistory.tokenDigest, tokenDigest))
            .limit(1)
      const row = current ?? historical
      if (!row) return null
      const refreshIdleExpiresAt = row.session.refreshIdleExpiresAt
      const refreshAbsoluteExpiresAt = row.session.refreshAbsoluteExpiresAt
      const currentRefreshTokenDigest = row.session.currentRefreshTokenDigest
      if (!refreshIdleExpiresAt || !refreshAbsoluteExpiresAt || !currentRefreshTokenDigest) {
        return null
      }
      const history = historical?.history ?? null
      return {
        account: mapAccount({ account: row.account, profile: row.profile }),
        session: mapClientSession(row.session),
        currentRefreshTokenDigest,
        refreshRotation: row.session.refreshRotation,
        refreshIdleExpiresAt,
        refreshAbsoluteExpiresAt,
        source: history ? 'history' : 'current',
        replacementRotation: history?.replacementRotation ?? null,
        graceExpiresAt: history?.graceExpiresAt ?? null,
      }
    },

    async rotateRefreshSession(input) {
      return db.transaction(async (tx) => {
        const [session] = await tx
          .update(learnerClientSessions)
          .set({
            currentRefreshTokenDigest: input.nextRefreshTokenDigest,
            refreshRotation: input.nextRotation,
            refreshIdleExpiresAt: input.nextIdleExpiresAt,
            lastUsedAt: input.rotatedAt,
          })
          .where(
            and(
              eq(learnerClientSessions.id, input.sessionId),
              eq(learnerClientSessions.currentRefreshTokenDigest, input.expectedCurrentDigest),
              isNull(learnerClientSessions.revokedAt),
            ),
          )
          .returning({ id: learnerClientSessions.id })
        if (!session) return false
        await tx.insert(learnerRefreshTokenHistory).values({
          sessionId: input.sessionId,
          tokenDigest: input.expectedCurrentDigest,
          replacementRotation: input.nextRotation,
          replacedAt: input.rotatedAt,
          graceExpiresAt: input.graceExpiresAt,
        })
        await tx.insert(learnerAccessTokens).values({
          sessionId: input.sessionId,
          tokenDigest: input.accessTokenDigest,
          expiresAt: input.accessTokenExpiresAt,
          issuedAt: input.rotatedAt,
        })
        if (input.event) {
          await tx
            .insert(learnerIdentityEvents)
            .values({ ...eventValues(input.event), sessionId: input.sessionId })
        }
        return true
      })
    },

    async getIdentitySummary(accountId) {
      return selectIdentitySummary(accountId)
    },

    async getActivePhoneDigest(accountId) {
      const [identity] = await db
        .select({ digest: learnerExternalIdentities.providerSubjectDigest })
        .from(learnerExternalIdentities)
        .where(
          and(
            eq(learnerExternalIdentities.accountId, accountId),
            eq(learnerExternalIdentities.provider, 'phone'),
            isNull(learnerExternalIdentities.inactiveAt),
          ),
        )
        .limit(1)
      return identity?.digest ?? null
    },

    async getIdempotencyRecord(input) {
      const [record] = await db
        .select({
          requestDigest: learnerIdempotencyKeys.requestDigest,
          response: learnerIdempotencyKeys.response,
          expiresAt: learnerIdempotencyKeys.expiresAt,
        })
        .from(learnerIdempotencyKeys)
        .where(
          and(
            eq(learnerIdempotencyKeys.accountId, input.accountId),
            eq(learnerIdempotencyKeys.operation, input.operation),
            eq(learnerIdempotencyKeys.keyDigest, input.keyDigest),
          ),
        )
        .limit(1)
      return record ?? null
    },

    async findIdempotencyRecordByRequest(input) {
      const [record] = await db
        .select({
          accountId: learnerIdempotencyKeys.accountId,
          requestDigest: learnerIdempotencyKeys.requestDigest,
          response: learnerIdempotencyKeys.response,
          expiresAt: learnerIdempotencyKeys.expiresAt,
        })
        .from(learnerIdempotencyKeys)
        .where(
          and(
            eq(learnerIdempotencyKeys.operation, input.operation),
            eq(learnerIdempotencyKeys.keyDigest, input.keyDigest),
            eq(learnerIdempotencyKeys.requestDigest, input.requestDigest),
            gt(learnerIdempotencyKeys.expiresAt, input.now),
          ),
        )
        .limit(1)
      return record ?? null
    },

    async updateNickname(input) {
      return db.transaction(async (tx) => {
        const [idempotencyKey] = await tx
          .insert(learnerIdempotencyKeys)
          .values({
            accountId: input.accountId,
            operation: 'profile.nickname.update',
            keyDigest: input.idempotencyKeyDigest,
            requestDigest: input.requestDigest,
            createdAt: input.updatedAt,
            expiresAt: input.expiresAt,
          })
          .onConflictDoNothing()
          .returning({ id: learnerIdempotencyKeys.id })
        if (!idempotencyKey) {
          const [existing] = await tx
            .select({ requestDigest: learnerIdempotencyKeys.requestDigest })
            .from(learnerIdempotencyKeys)
            .where(
              and(
                eq(learnerIdempotencyKeys.accountId, input.accountId),
                eq(learnerIdempotencyKeys.operation, 'profile.nickname.update'),
                eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
              ),
            )
            .limit(1)
          return existing?.requestDigest === input.requestDigest ? 'replayed' : 'conflict'
        }
        const [profile] = await tx
          .update(learnerProfiles)
          .set({ nickname: input.nickname, updatedAt: input.updatedAt })
          .where(eq(learnerProfiles.accountId, input.accountId))
          .returning({ accountId: learnerProfiles.accountId })
        if (!profile) throw new Error('Learner profile is missing')
        await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
        return 'updated'
      })
    },

    async bindPhoneIdentity(input) {
      try {
        return await db.transaction(async (tx) => {
          const [lockedAccount] = await tx
            .select({ id: learnerAccounts.id })
            .from(learnerAccounts)
            .where(eq(learnerAccounts.id, input.accountId))
            .limit(1)
            .for('update')
          if (!lockedAccount) throw new Error('Learner account is missing')

          await tx
            .delete(learnerIdempotencyKeys)
            .where(
              and(
                eq(learnerIdempotencyKeys.accountId, input.accountId),
                eq(learnerIdempotencyKeys.operation, 'profile.phone.wechat.put'),
                eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                lte(learnerIdempotencyKeys.expiresAt, input.changedAt),
              ),
            )
          const [idempotencyKey] = await tx
            .insert(learnerIdempotencyKeys)
            .values({
              accountId: input.accountId,
              operation: 'profile.phone.wechat.put',
              keyDigest: input.idempotencyKeyDigest,
              requestDigest: input.requestDigest,
              response: input.response,
              createdAt: input.changedAt,
              expiresAt: input.expiresAt,
            })
            .onConflictDoNothing()
            .returning({ id: learnerIdempotencyKeys.id })
          if (!idempotencyKey) {
            const [existing] = await tx
              .select({ requestDigest: learnerIdempotencyKeys.requestDigest })
              .from(learnerIdempotencyKeys)
              .where(
                and(
                  eq(learnerIdempotencyKeys.accountId, input.accountId),
                  eq(learnerIdempotencyKeys.operation, 'profile.phone.wechat.put'),
                  eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                ),
              )
              .limit(1)
            return existing?.requestDigest === input.requestDigest
              ? ('replayed' as const)
              : ('idempotencyConflict' as const)
          }

          const [currentPhone] = await tx
            .select({
              id: learnerExternalIdentities.id,
              providerSubjectDigest: learnerExternalIdentities.providerSubjectDigest,
            })
            .from(learnerExternalIdentities)
            .where(
              and(
                eq(learnerExternalIdentities.accountId, input.accountId),
                eq(learnerExternalIdentities.provider, 'phone'),
                isNull(learnerExternalIdentities.inactiveAt),
              ),
            )
            .limit(1)
          if (
            (currentPhone?.providerSubjectDigest ?? null) !== input.authorizedPreviousPhoneDigest
          ) {
            throw new PhoneIdentityStateChanged()
          }
          if (currentPhone?.providerSubjectDigest === input.phoneDigest) {
            await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
            return 'unchanged'
          }

          const [occupied] = await tx
            .select({ accountId: learnerExternalIdentities.accountId })
            .from(learnerExternalIdentities)
            .where(
              and(
                eq(learnerExternalIdentities.provider, 'phone'),
                eq(learnerExternalIdentities.providerAppId, 'global'),
                eq(learnerExternalIdentities.providerSubjectDigest, input.phoneDigest),
                isNull(learnerExternalIdentities.inactiveAt),
              ),
            )
            .limit(1)
          if (occupied && occupied.accountId !== input.accountId) {
            throw new PhoneIdentityConflict()
          }

          if (currentPhone) {
            await tx
              .update(learnerExternalIdentities)
              .set({ inactiveAt: input.changedAt })
              .where(eq(learnerExternalIdentities.id, currentPhone.id))
          }
          const [bound] = await tx
            .insert(learnerExternalIdentities)
            .values({
              accountId: input.accountId,
              provider: 'phone',
              providerAppId: 'global',
              providerSubjectDigest: input.phoneDigest,
              protectedSubject: input.protectedPhone,
              subjectHint: input.subjectHint,
              activeAt: input.changedAt,
            })
            .onConflictDoNothing()
            .returning({ id: learnerExternalIdentities.id })
          if (!bound) throw new PhoneIdentityConflict()
          await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
          return 'bound'
        })
      } catch (error) {
        if (error instanceof PhoneIdentityConflict) return 'phoneConflict'
        if (error instanceof PhoneIdentityStateChanged) return 'phoneStateChanged'
        throw error
      }
    },

    async appendLearnerEvent(input) {
      await db.insert(learnerIdentityEvents).values(eventValues(input))
    },

    async listAdminLearners(input) {
      const offset = (input.page - 1) * input.pageSize
      const search = input.query?.trim()
      const conditions = [
        input.status
          ? eq(learnerAccounts.status, storedStatusByDomainStatus[input.status])
          : undefined,
        search
          ? or(
              ilike(learnerProfiles.nickname, `%${search}%`),
              sql`${learnerAccounts.id}::text ilike ${`%${search}%`}`,
            )
          : undefined,
        input.createdFrom ? gte(learnerAccounts.createdAt, input.createdFrom) : undefined,
        input.createdBefore ? lt(learnerAccounts.createdAt, input.createdBefore) : undefined,
        input.activity ? learningActivityCondition(input.activity) : undefined,
      ]
      const [rows, totalRows] = await Promise.all([
        db
          .select({ account: learnerAccounts, profile: learnerProfiles })
          .from(learnerAccounts)
          .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
          .where(and(...conditions))
          .orderBy(desc(learnerAccounts.createdAt))
          .limit(input.pageSize)
          .offset(offset),
        db
          .select({ total: count() })
          .from(learnerAccounts)
          .leftJoin(learnerProfiles, eq(learnerProfiles.accountId, learnerAccounts.id))
          .where(and(...conditions)),
      ])
      const accountIds = rows.map((row) => row.account.id)
      const [identityRows, sessionCountRows, latestSessionRows] =
        accountIds.length === 0
          ? [[], [], []]
          : await Promise.all([
              db
                .select({
                  accountId: learnerExternalIdentities.accountId,
                  provider: learnerExternalIdentities.provider,
                  subjectHint: learnerExternalIdentities.subjectHint,
                })
                .from(learnerExternalIdentities)
                .where(
                  and(
                    inArray(learnerExternalIdentities.accountId, accountIds),
                    isNull(learnerExternalIdentities.inactiveAt),
                  ),
                ),
              db
                .select({
                  accountId: learnerClientSessions.accountId,
                  total: countDistinct(learnerClientSessions.id),
                })
                .from(learnerClientSessions)
                .innerJoin(
                  learnerAccessTokens,
                  eq(learnerAccessTokens.sessionId, learnerClientSessions.id),
                )
                .where(
                  and(
                    inArray(learnerClientSessions.accountId, accountIds),
                    isNull(learnerClientSessions.revokedAt),
                    isNull(learnerAccessTokens.revokedAt),
                    sql`${learnerAccessTokens.expiresAt} > now()`,
                  ),
                )
                .groupBy(learnerClientSessions.accountId),
              db
                .selectDistinctOn([learnerClientSessions.accountId])
                .from(learnerClientSessions)
                .where(inArray(learnerClientSessions.accountId, accountIds))
                .orderBy(learnerClientSessions.accountId, desc(learnerClientSessions.lastUsedAt)),
            ])
      const latestSessions = new Map(latestSessionRows.map((row) => [row.accountId, row]))
      const identitiesByAccount = new Map<string, LearnerIdentitySummary>()
      for (const identity of identityRows) {
        const summary = identitiesByAccount.get(identity.accountId) ?? {
          loginProviders: [],
          maskedPhone: null,
        }
        if (identity.provider === 'phone') summary.maskedPhone = identity.subjectHint
        else summary.loginProviders.push(identity.provider)
        identitiesByAccount.set(identity.accountId, summary)
      }
      const sessionCounts = new Map(sessionCountRows.map((row) => [row.accountId, row.total]))
      return {
        items: rows.map((row) => {
          const account = mapAccount(row)
          const identity = identitiesByAccount.get(account.id)
          return {
            accountId: account.id,
            status: account.status,
            nickname: account.nickname,
            avatarPresetId: account.avatarPresetId,
            customAvatarId: account.customAvatarId,
            loginProviders: identity?.loginProviders ?? [],
            maskedPhone: identity?.maskedPhone ?? null,
            activeSessionCount: sessionCounts.get(account.id) ?? 0,
            lastAuthenticatedAt: account.lastAuthenticatedAt,
            createdAt: account.createdAt,
            latestDevice: latestDevice(latestSessions.get(account.id)),
            acquisition:
              row.account.acquisitionScene !== null ||
              row.account.acquisitionChannel !== null ||
              row.account.acquisitionShareChallengeId !== null
                ? {
                    scene: row.account.acquisitionScene,
                    channel: row.account.acquisitionChannel,
                    fromShareChallenge: row.account.acquisitionShareChallengeId !== null,
                  }
                : null,
          }
        }),
        total: totalRows[0]?.total ?? 0,
        page: input.page,
        pageSize: input.pageSize,
      }
    },

    async getAdminLearnerDetail(accountId) {
      const account = await selectAccountById(db, accountId)
      if (!account) return null
      const [identity, sessions, eventRows] = await Promise.all([
        selectIdentitySummary(accountId),
        db
          .select()
          .from(learnerClientSessions)
          .where(eq(learnerClientSessions.accountId, accountId))
          .orderBy(desc(learnerClientSessions.issuedAt))
          .limit(50),
        db
          .select({
            id: learnerIdentityEvents.id,
            action: learnerIdentityEvents.action,
            actor: learnerIdentityEvents.actor,
            internalReason: learnerIdentityEvents.internalReason,
            ipAddress: learnerIdentityEvents.ipAddress,
            occurredAt: learnerIdentityEvents.occurredAt,
          })
          .from(learnerIdentityEvents)
          .where(eq(learnerIdentityEvents.accountId, accountId))
          .orderBy(desc(learnerIdentityEvents.occurredAt))
          .limit(50),
      ])
      const activeSessionRows =
        sessions.length === 0
          ? []
          : await db
              .selectDistinct({ sessionId: learnerAccessTokens.sessionId })
              .from(learnerAccessTokens)
              .where(
                and(
                  inArray(
                    learnerAccessTokens.sessionId,
                    sessions.map((session) => session.id),
                  ),
                  isNull(learnerAccessTokens.revokedAt),
                  sql`${learnerAccessTokens.expiresAt} > now()`,
                ),
              )
      const activeSessionIds = new Set(activeSessionRows.map((row) => row.sessionId))
      return {
        accountId: account.id,
        status: account.status,
        nickname: account.nickname,
        avatarPresetId: account.avatarPresetId,
        customAvatarId: account.customAvatarId,
        loginProviders: identity.loginProviders,
        maskedPhone: identity.maskedPhone,
        activeSessionCount: sessions.filter(
          (session) => !session.revokedAt && activeSessionIds.has(session.id),
        ).length,
        lastAuthenticatedAt: account.lastAuthenticatedAt,
        createdAt: account.createdAt,
        securityVersion: account.securityVersion,
        sessions: sessions.map((session) => ({
          ...mapClientSession(session),
          active: !session.revokedAt && activeSessionIds.has(session.id),
          networkRegion: sessionNetworkRegion(session),
        })),
        events: eventRows satisfies AdminLearnerEvent[],
      }
    },

    async transitionAccountStatus(input) {
      return db.transaction(async (tx) => {
        const target = storedStatusByDomainStatus[input.to]
        const [account] = await tx
          .update(learnerAccounts)
          .set({
            status: target,
            securityVersion: sql`${learnerAccounts.securityVersion} + 1`,
            suspendedAt: input.to === 'suspended' ? input.changedAt : null,
            updatedAt: input.changedAt,
          })
          .where(
            and(
              eq(learnerAccounts.id, input.accountId),
              eq(learnerAccounts.status, storedStatusByDomainStatus[input.from]),
            ),
          )
          .returning({ id: learnerAccounts.id })
        if (!account) return false
        if (input.to === 'suspended') {
          const sessionIds = tx
            .select({ id: learnerClientSessions.id })
            .from(learnerClientSessions)
            .where(
              and(
                eq(learnerClientSessions.accountId, input.accountId),
                isNull(learnerClientSessions.revokedAt),
              ),
            )
          await tx
            .update(learnerAccessTokens)
            .set({ revokedAt: input.changedAt })
            .where(inArray(learnerAccessTokens.sessionId, sessionIds))
          await tx
            .update(learnerClientSessions)
            .set({ revokedAt: input.changedAt, revokeReasonCode: 'account_suspended' })
            .where(
              and(
                eq(learnerClientSessions.accountId, input.accountId),
                isNull(learnerClientSessions.revokedAt),
              ),
            )
        }
        await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
        return true
      })
    },

    async revokeAccountSessions(input) {
      return db.transaction(async (tx) => {
        const sessionConditions = and(
          eq(learnerClientSessions.accountId, input.accountId),
          input.sessionId ? eq(learnerClientSessions.id, input.sessionId) : undefined,
          isNull(learnerClientSessions.revokedAt),
        )
        const sessionRows = await tx
          .select({ id: learnerClientSessions.id })
          .from(learnerClientSessions)
          .where(sessionConditions)
          .for('update')
        if (input.sessionId && sessionRows.length === 0) return false
        if (input.bumpSecurityVersion) {
          const [account] = await tx
            .update(learnerAccounts)
            .set({
              securityVersion: sql`${learnerAccounts.securityVersion} + 1`,
              updatedAt: input.revokedAt,
            })
            .where(eq(learnerAccounts.id, input.accountId))
            .returning({ id: learnerAccounts.id })
          if (!account) return false
        }
        const sessionIds = sessionRows.map((session) => session.id)
        if (sessionIds.length > 0) {
          await tx
            .update(learnerAccessTokens)
            .set({ revokedAt: input.revokedAt })
            .where(inArray(learnerAccessTokens.sessionId, sessionIds))
          await tx
            .update(learnerClientSessions)
            .set({ revokedAt: input.revokedAt, revokeReasonCode: input.reasonCode })
            .where(inArray(learnerClientSessions.id, sessionIds))
        }
        await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
        return true
      })
    },

    async findActiveClosureRequest(accountId) {
      const [request] = await db
        .select()
        .from(learnerClosureRequests)
        .where(
          and(
            eq(learnerClosureRequests.accountId, accountId),
            inArray(learnerClosureRequests.status, ['pending', 'finalizing']),
          ),
        )
        .limit(1)
      return request ? mapClosureRequest(request) : null
    },

    async findActionToken(tokenDigest) {
      const [token] = await db
        .select()
        .from(learnerActionTokens)
        .where(eq(learnerActionTokens.tokenDigest, tokenDigest))
        .limit(1)
      if (!token) return null
      const [request] = token.closureRequestId
        ? await db
            .select({ priorStatus: learnerClosureRequests.priorStatus })
            .from(learnerClosureRequests)
            .where(eq(learnerClosureRequests.id, token.closureRequestId))
            .limit(1)
        : []
      return {
        accountId: token.accountId,
        purpose: token.purpose === 'closure_reauth' ? 'closureReauth' : 'closureCancel',
        closureRequestId: token.closureRequestId,
        channel: token.channel,
        priorStatus: request?.priorStatus ?? null,
        expiresAt: token.expiresAt,
        consumedAt: token.consumedAt,
      }
    },

    async initiateClosure(input) {
      try {
        return await db.transaction(async (tx) => {
          await tx
            .delete(learnerIdempotencyKeys)
            .where(
              and(
                eq(learnerIdempotencyKeys.accountId, input.accountId),
                eq(learnerIdempotencyKeys.operation, 'account.closure.create'),
                eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                lte(learnerIdempotencyKeys.expiresAt, input.requestedAt),
              ),
            )
          const [idempotencyKey] = await tx
            .insert(learnerIdempotencyKeys)
            .values({
              accountId: input.accountId,
              operation: 'account.closure.create',
              keyDigest: input.idempotencyKeyDigest,
              requestDigest: input.requestDigest,
              createdAt: input.requestedAt,
              expiresAt: input.idempotencyExpiresAt,
            })
            .onConflictDoNothing()
            .returning({ id: learnerIdempotencyKeys.id })
          if (!idempotencyKey) {
            const [existing] = await tx
              .select({
                requestDigest: learnerIdempotencyKeys.requestDigest,
                response: learnerIdempotencyKeys.response,
              })
              .from(learnerIdempotencyKeys)
              .where(
                and(
                  eq(learnerIdempotencyKeys.accountId, input.accountId),
                  eq(learnerIdempotencyKeys.operation, 'account.closure.create'),
                  eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                ),
              )
              .limit(1)
            if (existing?.requestDigest !== input.requestDigest) {
              return { status: 'idempotencyConflict' as const }
            }
            const closureRequestId = existing.response?.closureRequestId
            if (typeof closureRequestId !== 'string') throw new ClosureMutationConflict()
            const [request] = await tx
              .select()
              .from(learnerClosureRequests)
              .where(
                and(
                  eq(learnerClosureRequests.id, closureRequestId),
                  eq(learnerClosureRequests.accountId, input.accountId),
                ),
              )
              .limit(1)
            if (!request) throw new ClosureMutationConflict()
            return { status: 'replayed' as const, request: mapClosureRequest(request) }
          }
          const [token] = await tx
            .update(learnerActionTokens)
            .set({ consumedAt: input.requestedAt })
            .where(
              and(
                eq(learnerActionTokens.accountId, input.accountId),
                eq(learnerActionTokens.purpose, 'closure_reauth'),
                eq(learnerActionTokens.tokenDigest, input.reauthTokenDigest),
                isNull(learnerActionTokens.consumedAt),
                gt(learnerActionTokens.expiresAt, input.requestedAt),
              ),
            )
            .returning({ id: learnerActionTokens.id })
          if (!token) throw new ClosureMutationConflict()
          const [account] = await tx
            .update(learnerAccounts)
            .set({
              status: 'closure_pending',
              securityVersion: sql`${learnerAccounts.securityVersion} + 1`,
              closurePendingAt: input.requestedAt,
              updatedAt: input.requestedAt,
            })
            .where(
              and(
                eq(learnerAccounts.id, input.accountId),
                eq(learnerAccounts.status, storedStatusByDomainStatus[input.expectedStatus]),
              ),
            )
            .returning({ id: learnerAccounts.id })
          if (!account) throw new ClosureMutationConflict()
          const [request] = await tx
            .insert(learnerClosureRequests)
            .values({
              accountId: input.accountId,
              priorStatus: input.expectedStatus,
              requestedAt: input.requestedAt,
              scheduledFor: input.scheduledFor,
              finalizationAvailableAt: input.scheduledFor,
            })
            .returning()
          if (!request) throw new ClosureMutationConflict()
          await tx
            .update(learnerIdempotencyKeys)
            .set({ response: { closureRequestId: request.id } })
            .where(eq(learnerIdempotencyKeys.id, idempotencyKey.id))
          await tx.insert(learnerClosureParticipantStates).values(
            input.participantKeys.map((participantKey) => ({
              closureRequestId: request.id,
              participantKey,
            })),
          )
          const sessionIds = tx
            .select({ id: learnerClientSessions.id })
            .from(learnerClientSessions)
            .where(eq(learnerClientSessions.accountId, input.accountId))
          await tx
            .update(learnerAccessTokens)
            .set({ revokedAt: input.requestedAt })
            .where(
              and(
                inArray(learnerAccessTokens.sessionId, sessionIds),
                isNull(learnerAccessTokens.revokedAt),
              ),
            )
          await tx
            .update(learnerClientSessions)
            .set({ revokedAt: input.requestedAt, revokeReasonCode: 'closure_requested' })
            .where(
              and(
                eq(learnerClientSessions.accountId, input.accountId),
                isNull(learnerClientSessions.revokedAt),
              ),
            )
          await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
          return { status: 'applied' as const, request: mapClosureRequest(request) }
        })
      } catch (error) {
        if (error instanceof ClosureMutationConflict) return { status: 'invalid' as const }
        throw error
      }
    },

    async cancelClosure(input) {
      try {
        return await db.transaction(async (tx) => {
          await tx
            .delete(learnerIdempotencyKeys)
            .where(
              and(
                eq(learnerIdempotencyKeys.accountId, input.accountId),
                eq(learnerIdempotencyKeys.operation, 'account.closure.cancel'),
                eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                lte(learnerIdempotencyKeys.expiresAt, input.cancelledAt),
              ),
            )
          const [idempotencyKey] = await tx
            .insert(learnerIdempotencyKeys)
            .values({
              accountId: input.accountId,
              operation: 'account.closure.cancel',
              keyDigest: input.idempotencyKeyDigest,
              requestDigest: input.requestDigest,
              createdAt: input.cancelledAt,
              expiresAt: input.idempotencyExpiresAt,
            })
            .onConflictDoNothing()
            .returning({ id: learnerIdempotencyKeys.id })
          if (!idempotencyKey) {
            const [existing] = await tx
              .select({
                requestDigest: learnerIdempotencyKeys.requestDigest,
                response: learnerIdempotencyKeys.response,
              })
              .from(learnerIdempotencyKeys)
              .where(
                and(
                  eq(learnerIdempotencyKeys.accountId, input.accountId),
                  eq(learnerIdempotencyKeys.operation, 'account.closure.cancel'),
                  eq(learnerIdempotencyKeys.keyDigest, input.idempotencyKeyDigest),
                ),
              )
              .limit(1)
            if (existing?.requestDigest !== input.requestDigest) {
              return { status: 'idempotencyConflict' as const }
            }
            const closureRequestId = existing.response?.closureRequestId
            if (
              typeof closureRequestId !== 'string' ||
              closureRequestId !== input.closureRequestId
            ) {
              throw new ClosureMutationConflict()
            }
            const [request] = await tx
              .select()
              .from(learnerClosureRequests)
              .where(
                and(
                  eq(learnerClosureRequests.id, closureRequestId),
                  eq(learnerClosureRequests.accountId, input.accountId),
                ),
              )
              .limit(1)
            const storedAccount = await selectAccountById(tx, input.accountId)
            if (!request || !storedAccount) throw new ClosureMutationConflict()
            return {
              status: 'replayed' as const,
              request: mapClosureRequest(request),
              account: storedAccount,
            }
          }
          const [token] = await tx
            .update(learnerActionTokens)
            .set({ consumedAt: input.cancelledAt })
            .where(
              and(
                eq(learnerActionTokens.tokenDigest, input.actionTokenDigest),
                eq(learnerActionTokens.accountId, input.accountId),
                eq(learnerActionTokens.purpose, 'closure_cancel'),
                isNull(learnerActionTokens.consumedAt),
                gt(learnerActionTokens.expiresAt, input.cancelledAt),
              ),
            )
            .returning()
          if (!token?.closureRequestId || token.closureRequestId !== input.closureRequestId) {
            throw new ClosureMutationConflict()
          }
          const [request] = await tx
            .update(learnerClosureRequests)
            .set({ status: 'cancelled', cancelledAt: input.cancelledAt })
            .where(
              and(
                eq(learnerClosureRequests.id, token.closureRequestId),
                eq(learnerClosureRequests.accountId, token.accountId),
                eq(learnerClosureRequests.status, 'pending'),
                gt(learnerClosureRequests.scheduledFor, input.cancelledAt),
              ),
            )
            .returning()
          if (!request) throw new ClosureMutationConflict()
          const [storedAccount] = await tx
            .update(learnerAccounts)
            .set({
              status: request.priorStatus,
              securityVersion: sql`${learnerAccounts.securityVersion} + 1`,
              closurePendingAt: null,
              updatedAt: input.cancelledAt,
            })
            .where(
              and(
                eq(learnerAccounts.id, request.accountId),
                eq(learnerAccounts.status, 'closure_pending'),
              ),
            )
            .returning()
          if (!storedAccount) throw new ClosureMutationConflict()
          await tx
            .update(learnerIdempotencyKeys)
            .set({ response: { closureRequestId: request.id } })
            .where(eq(learnerIdempotencyKeys.id, idempotencyKey.id))
          await tx.insert(learnerIdentityEvents).values(eventValues(input.event))
          const profile = await tx
            .select()
            .from(learnerProfiles)
            .where(eq(learnerProfiles.accountId, request.accountId))
            .limit(1)
          return {
            status: 'applied' as const,
            request: mapClosureRequest(request),
            account: mapAccount({ account: storedAccount, profile: profile[0] ?? null }),
          }
        })
      } catch (error) {
        if (error instanceof ClosureMutationConflict) return { status: 'invalid' as const }
        throw error
      }
    },

    async claimDueClosure(now) {
      return db.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(learnerClosureRequests)
          .where(
            or(
              and(
                eq(learnerClosureRequests.status, 'pending'),
                lte(learnerClosureRequests.finalizationAvailableAt, now),
              ),
              and(
                eq(learnerClosureRequests.status, 'finalizing'),
                lte(learnerClosureRequests.finalizationAvailableAt, now),
              ),
            ),
          )
          .orderBy(asc(learnerClosureRequests.scheduledFor))
          .limit(1)
          .for('update', { skipLocked: true })
        if (!request) return null
        await tx
          .update(learnerClosureRequests)
          .set({
            status: 'finalizing',
            finalizingAt: now,
            finalizationAvailableAt: new Date(now.getTime() + closureFinalizationLeaseMs),
            attempts: sql`${learnerClosureRequests.attempts} + 1`,
            lastFailureCode: null,
          })
          .where(eq(learnerClosureRequests.id, request.id))
        const participants = await tx
          .select({
            key: learnerClosureParticipantStates.participantKey,
            completedAt: learnerClosureParticipantStates.completedAt,
          })
          .from(learnerClosureParticipantStates)
          .where(eq(learnerClosureParticipantStates.closureRequestId, request.id))
        return { request: { ...mapClosureRequest(request), status: 'finalizing' }, participants }
      })
    },

    async markClosureParticipantCompleted(requestId, key, completedAt) {
      await db
        .update(learnerClosureParticipantStates)
        .set({
          completedAt,
          attempts: sql`${learnerClosureParticipantStates.attempts} + 1`,
          lastFailureCode: null,
        })
        .where(
          and(
            eq(learnerClosureParticipantStates.closureRequestId, requestId),
            eq(learnerClosureParticipantStates.participantKey, key),
            isNull(learnerClosureParticipantStates.completedAt),
          ),
        )
    },

    async recordClosureParticipantFailure(requestId, key, failureCode, retryAt) {
      await db.transaction(async (tx) => {
        await tx
          .update(learnerClosureParticipantStates)
          .set({
            attempts: sql`${learnerClosureParticipantStates.attempts} + 1`,
            lastFailureCode: failureCode,
          })
          .where(
            and(
              eq(learnerClosureParticipantStates.closureRequestId, requestId),
              eq(learnerClosureParticipantStates.participantKey, key),
            ),
          )
        await tx
          .update(learnerClosureRequests)
          .set({
            status: 'pending',
            finalizingAt: null,
            finalizationAvailableAt: retryAt,
            lastFailureCode: failureCode,
          })
          .where(
            and(
              eq(learnerClosureRequests.id, requestId),
              eq(learnerClosureRequests.status, 'finalizing'),
            ),
          )
      })
    },

    async finalizeIdentityClosure(requestId, closedAt) {
      const result = await db.execute<{ completed: boolean }>(
        sql`select public.finalize_learner_identity_closure(${requestId}::uuid, ${closedAt.toISOString()}::timestamptz) as completed`,
      )
      return result[0]?.completed ?? false
    },

    async pruneExpiredRecords(cutoff) {
      const result = await db.execute<{ deleted_count: number }>(
        sql`select public.prune_learner_identity_records(${cutoff.toISOString()}::timestamptz) as deleted_count`,
      )
      return result[0]?.deleted_count ?? 0
    },
  }
}
