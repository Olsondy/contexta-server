import type { NetworkRegion } from '@/modules/learner-identity/network-region'
import type { AcquisitionSource } from './acquisition'

export const learnerAccountStatuses = ['active', 'suspended', 'closurePending', 'closed'] as const

export type LearnerAccountStatus = (typeof learnerAccountStatuses)[number]

export const loginIdentityProviders = ['wechat', 'qq'] as const
export type LoginIdentityProvider = (typeof loginIdentityProviders)[number]

export type LearnerAccount = {
  id: string
  status: LearnerAccountStatus
  securityVersion: number
  nickname: string | null
  avatarPresetId: string | null
  customAvatarId: string | null
  lastAuthenticatedAt: Date | null
  suspendedAt: Date | null
  closurePendingAt: Date | null
  closedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

export type LearnerAccountCapability = 'ordinaryAccess' | 'closureReauth' | 'closureAction'

export type ResolveProviderAccountInput = {
  provider: LoginIdentityProvider
  providerAppId: string
  providerSubject: string
  /** Stored only when this call creates the account (ADR 0103). */
  acquisition?: AcquisitionSource | null
}

export type ResolveProviderAccountResult = {
  account: LearnerAccount
  created: boolean
}

export type ClientChannel = LoginIdentityProvider

export const clientRuntimes = ['device', 'devtools'] as const
export type ClientRuntime = (typeof clientRuntimes)[number]

export const clientPlatforms = ['ios', 'android', 'windows', 'macos', 'linux', 'unknown'] as const
export type ClientPlatform = (typeof clientPlatforms)[number]

export type ClientContext = {
  instanceId: string
  runtime: ClientRuntime
  platform: ClientPlatform
  appVersion: string
}

export type ClientSessionSummary = {
  id: string
  accountId: string
  channel: ClientChannel
  familyId: string
  securityVersion: number
  client: ClientContext | null
  issuedAt: Date
  lastUsedAt: Date
  revokedAt: Date | null
}

export type LearnerAccessPrincipal = {
  account: LearnerAccount
  session: ClientSessionSummary
}

export type IssuedAccessCredential = {
  accessToken: string
  accessTokenExpiresAt: Date
  sessionId: string
}

export type ClosureActionCredentialResult = {
  purpose: 'closureAction'
  account: LearnerAccount
  closureRequestId: string
  scheduledCloseAt: Date
  closureActionToken: string
  expiresAt: Date
}

export type WechatLoginResult =
  | (ResolveProviderAccountResult & IssuedAccessCredential & { purpose: 'login' })
  | ClosureReauthCredentialResult
  | ClosureActionCredentialResult

export type QqOAuthPurpose = 'login' | 'accountClosure'

export type QqOAuthStartResult = {
  state: string
  expiresAt: Date
}

export type QqOAuthCallbackResult = {
  handoffCode: string
  expiresAt: Date
}

export type QqLoginCredentialResult = IssuedAccessCredential & {
  purpose: 'login'
  account: LearnerAccount
  refreshToken: string
  refreshIdleExpiresAt: Date
  refreshAbsoluteExpiresAt: Date
}

export type ClosureReauthCredentialResult = {
  purpose: 'accountClosure'
  account: LearnerAccount
  closureReauthToken: string
  expiresAt: Date
}

export type QqHandoffResult =
  | QqLoginCredentialResult
  | ClosureReauthCredentialResult
  | ClosureActionCredentialResult

export type QqRefreshResult = IssuedAccessCredential & {
  account: LearnerAccount
  refreshToken: string
  refreshIdleExpiresAt: Date
  refreshAbsoluteExpiresAt: Date
}

export type LearnerProfile = {
  accountId: string
  nickname: string
  avatarPresetId: string
  customAvatarId: string | null
  loginProviders: LoginIdentityProvider[]
  maskedPhone: string | null
}

export type LearnerAdminActor = {
  adminUserId: string
  role: import('@/modules/auth/roles').AdminRole
  requestId?: string
}

export type AdminLearnerListItem = {
  accountId: string
  status: LearnerAccountStatus
  nickname: string | null
  avatarPresetId: string | null
  customAvatarId: string | null
  loginProviders: LoginIdentityProvider[]
  maskedPhone: string | null
  activeSessionCount: number
  lastAuthenticatedAt: Date | null
  createdAt: Date
  activitySummary?: LearnerActivitySummary
  /** The most recently used client session; listed accounts only. */
  latestDevice?: AdminLearnerDevice | null
  /** First-touch source (ADR 0103); listed accounts only. */
  acquisition?: AdminLearnerAcquisition | null
}

export type AdminLearnerDevice = {
  client: ClientContext | null
  networkRegion: NetworkRegion | null
  lastUsedAt: Date
}

export type AdminLearnerAcquisition = {
  scene: number | null
  channel: string | null
  fromShareChallenge: boolean
}

/** Learning recency over answered, revealed or skipped questions. */
export type LearnerActivityFilter = 'active7d' | 'inactive30d' | 'never'

export type AdminLearnerSession = ClientSessionSummary & {
  active: boolean
  networkRegion: NetworkRegion | null
}

export type AdminLearnerEvent = {
  id: string
  action: string
  actor: 'learner' | 'admin' | 'system'
  internalReason: string | null
  ipAddress: string | null
  occurredAt: Date
}

export type AdminLearnerDetail = AdminLearnerListItem & {
  securityVersion: number
  sessions: AdminLearnerSession[]
  events: AdminLearnerEvent[]
}

export type AdminLearnerPage = {
  items: AdminLearnerListItem[]
  total: number
  page: number
  pageSize: number
}

export type LearnerClosureRequest = {
  id: string
  accountId: string
  priorStatus: 'active' | 'suspended'
  status: 'pending' | 'finalizing' | 'cancelled' | 'completed'
  requestedAt: Date
  scheduledFor: Date
  cancelledAt: Date | null
  completedAt: Date | null
}

export type CancelClosureResult = {
  account: LearnerAccount
  closureRequestId: string
  priorStatus: 'active' | 'suspended'
}

export type LearnerActivitySummary = {
  accountId: string
  currentWordbook: { id: string; name: string } | null
  completedWordCount: number
  favoriteCount: number
  lastLearnedAt: Date | null
}

/** Implemented by Learning Facts later; callers must tolerate an absent reader. */
export interface LearnerActivitySummaryReader {
  readByAccountIds(accountIds: readonly string[]): Promise<Map<string, LearnerActivitySummary>>
}

export interface LearnerIdentityService {
  resolveProviderAccount(input: ResolveProviderAccountInput): Promise<ResolveProviderAccountResult>
  getAccount(accountId: string): Promise<LearnerAccount | null>
  requireCapability(
    accountId: string,
    capability: LearnerAccountCapability,
  ): Promise<LearnerAccount>
  loginWithWechat(
    authorizationCode: string,
    purpose?: 'login' | 'accountClosure',
    client?: ClientContext,
    ipAddress?: string | null,
    acquisition?: AcquisitionSource | null,
  ): Promise<WechatLoginResult>
  authenticateAccessToken(accessToken: string): Promise<LearnerAccessPrincipal>
  revokeCurrentSession(principal: LearnerAccessPrincipal): Promise<void>
  revokeSessionByRefreshToken(refreshToken: string): Promise<void>
  beginQqOAuth(input: {
    purpose: QqOAuthPurpose
    codeChallenge: string
    callbackContext: string
  }): Promise<QqOAuthStartResult>
  completeQqOAuthCallback(input: {
    state: string
    authorizationCode: string
    callbackContext: string
  }): Promise<QqOAuthCallbackResult>
  exchangeQqHandoff(
    handoffCode: string,
    codeVerifier: string,
    ipAddress?: string | null,
  ): Promise<QqHandoffResult>
  refreshQqSession(refreshToken: string, ipAddress?: string | null): Promise<QqRefreshResult>
  getProfile(principal: LearnerAccessPrincipal): Promise<LearnerProfile>
  updateNickname(input: {
    principal: LearnerAccessPrincipal
    nickname: string
    idempotencyKey: string
    requestId?: string
  }): Promise<LearnerProfile>
  bindWechatPhone(input: {
    principal: LearnerAccessPrincipal
    phoneCode: string
    loginCode?: string
    idempotencyKey: string
    requestId?: string
  }): Promise<LearnerProfile>
  listLearners(
    input: {
      query?: string
      status?: LearnerAccountStatus
      /** Inclusive start and exclusive end of the registration time range. */
      createdFrom?: Date
      createdBefore?: Date
      activity?: LearnerActivityFilter
      page?: number
      pageSize?: number
    },
    actor: LearnerAdminActor,
  ): Promise<AdminLearnerPage>
  getLearnerDetail(accountId: string, actor: LearnerAdminActor): Promise<AdminLearnerDetail | null>
  suspendLearner(accountId: string, reason: string, actor: LearnerAdminActor): Promise<void>
  restoreLearner(accountId: string, reason: string, actor: LearnerAdminActor): Promise<void>
  revokeLearnerSession(
    accountId: string,
    sessionId: string,
    reason: string,
    actor: LearnerAdminActor,
  ): Promise<void>
  revokeAllLearnerSessions(
    accountId: string,
    reason: string,
    actor: LearnerAdminActor,
  ): Promise<void>
  initiateClosure(input: {
    closureReauthToken: string
    confirmed: boolean
    idempotencyKey: string
    requestId?: string
  }): Promise<LearnerClosureRequest>
  cancelClosure(input: {
    closureRequestId: string
    closureActionToken: string
    idempotencyKey: string
    requestId?: string
  }): Promise<CancelClosureResult>
  finalizeDueClosures(limit?: number): Promise<{ completed: number; deferred: number }>
  pruneExpiredLearnerIdentityRecords(cutoff?: Date): Promise<number>
}
