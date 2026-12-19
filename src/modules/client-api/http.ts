import { isIP } from 'node:net'
import { NextResponse } from 'next/server'
import { ZodError } from 'zod'
import { apiError } from '@/lib/api-response'
import { createRequestId } from '@/lib/request-id'
import { CardReadingLikeError } from '@/modules/card-reading-likes/domain'
import { type ClientApiErrorDefinition, clientApiErrors } from '@/modules/client-api/error-catalog'
import { rememberClientApiError } from '@/modules/client-api/error-diagnostics'
import { MediaPlaybackError } from '@/modules/client-api/media-playback-service'
import { LearnerIdentityError } from '@/modules/learner-identity/domain'
import { LearnerProviderError } from '@/modules/learner-identity/provider-adapters'
import { LearningFactsError } from '@/modules/learning-facts/domain'
import { PurchaseError } from '@/modules/purchases/domain'
import { QuestionReportError } from '@/modules/question-reports/domain'
import { ShareChallengeError } from '@/modules/share-challenges/domain'
import {
  WordbookEntitlementError,
  type WordbookEntitlementErrorCode,
} from '@/modules/wordbook-entitlements/domain'

export const clientRefreshCookieName = 'contexta_refresh'

export class ClientApiTransportError extends Error {
  constructor(
    readonly definition: ClientApiErrorDefinition,
    readonly details?: Record<string, unknown>,
  ) {
    super(definition.message)
    this.name = 'ClientApiTransportError'
  }
}

export function clientApiOk(
  schema: { parse(value: unknown): unknown },
  data: Record<string, unknown>,
  init?: ResponseInit,
) {
  const requestId = createRequestId()
  let body: unknown
  try {
    body = schema.parse(JSON.parse(JSON.stringify({ ...data, requestId })))
  } catch (cause) {
    throw new ClientApiContractViolationError(cause)
  }
  return NextResponse.json(body, {
    ...init,
    headers: { 'x-request-id': requestId, ...init?.headers },
  })
}

class ClientApiContractViolationError extends Error {
  constructor(cause: unknown) {
    super('Client API response does not match its public contract', { cause })
    this.name = 'ClientApiContractViolationError'
  }
}

export function bearerCredential(request: Request): string {
  const authorization = request.headers.get('authorization')
  const match = authorization?.match(/^Bearer\s+(\S+)$/i)
  if (!match?.[1]) throw new ClientApiTransportError(clientApiErrors.authenticationRequired)
  return match[1]
}

/**
 * The requester's IP as forwarded by our Nginx, which appends the peer address as the last
 * `X-Forwarded-For` entry. Returns null when no valid IPv4 or IPv6 address is present.
 */
export function clientIpAddress(request: Request): string | null {
  const forwarded = request.headers
    .get('x-forwarded-for')
    ?.split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1)
  const candidate = forwarded ?? request.headers.get('x-real-ip')?.trim()
  return candidate && candidate.length <= 64 && isIP(candidate) ? candidate : null
}

export function idempotencyKey(request: Request): string {
  const key = request.headers.get('idempotency-key')?.trim()
  if (!key) throw new ClientApiTransportError(clientApiErrors.idempotencyKeyRequired)
  if (key.length < 8 || key.length > 160) {
    throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  }
  return key
}

export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new ClientApiTransportError(clientApiErrors.invalidRequest)
  }
}

export function cookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie')
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() === name) {
      return decodeURIComponent(part.slice(separator + 1).trim())
    }
  }
  return null
}

const identityErrorMap = {
  INVALID_INPUT: clientApiErrors.invalidRequest,
  AUTHENTICATION_FAILED: clientApiErrors.authenticationFailed,
  SESSION_EXPIRED: clientApiErrors.sessionExpired,
  ACCOUNT_RESTRICTED: clientApiErrors.accountSuspended,
  ACCOUNT_CLOSURE_PENDING: clientApiErrors.accountClosurePending,
  ACCOUNT_NOT_FOUND: clientApiErrors.authenticationFailed,
  OAUTH_STATE_INVALID: clientApiErrors.oauthStateInvalid,
  OAUTH_TRANSACTION_EXPIRED: clientApiErrors.oauthTransactionExpired,
  OAUTH_CALLBACK_REPLAYED: clientApiErrors.oauthCallbackReplayed,
  HANDOFF_INVALID: clientApiErrors.handoffInvalid,
  HANDOFF_EXPIRED: clientApiErrors.handoffExpired,
  HANDOFF_REPLAYED: clientApiErrors.handoffReplayed,
  REFRESH_TOKEN_REUSED: clientApiErrors.refreshTokenReused,
  IDEMPOTENCY_CONFLICT: clientApiErrors.idempotencyConflict,
  PHONE_ALREADY_BOUND: clientApiErrors.phoneAlreadyBound,
  REAUTHENTICATION_REQUIRED: clientApiErrors.closureReauthenticationRequired,
  CLOSURE_INVALID: clientApiErrors.closureStateConflict,
  INVALID_STATE: clientApiErrors.closureStateConflict,
  IDENTITY_CONFLICT: clientApiErrors.authenticationFailed,
  INSUFFICIENT_PERMISSION: clientApiErrors.accountSuspended,
  SESSION_NOT_FOUND: clientApiErrors.authenticationFailed,
  AVATAR_UPLOAD_NOT_AVAILABLE: clientApiErrors.avatarUploadNotAvailable,
  AVATAR_IMAGE_INVALID: clientApiErrors.avatarImageInvalid,
  AVATAR_RATE_LIMITED: clientApiErrors.rateLimited,
  AVATAR_STORAGE_UNAVAILABLE: clientApiErrors.avatarStorageUnavailable,
  AVATAR_NOT_FOUND: clientApiErrors.avatarNotFound,
} as const

const learningErrorMap = {
  INVALID_INPUT: clientApiErrors.invalidRequest,
  ACCOUNT_UNAVAILABLE: clientApiErrors.accountSuspended,
  RELEASE_CHANGED: clientApiErrors.releaseChanged,
  RELEASE_REVOKED: clientApiErrors.releaseRevoked,
  CONTENT_UNAVAILABLE: clientApiErrors.contentUnavailable,
  CONTENT_UPDATED: clientApiErrors.contentUpdated,
  NO_TRAINING_QUESTIONS: clientApiErrors.noTrainingQuestions,
  NO_REVIEW_QUESTIONS: clientApiErrors.noReviewQuestions,
  SESSION_NOT_FOUND: clientApiErrors.sessionNotFound,
  SESSION_TERMINAL: clientApiErrors.sessionTerminal,
  PRACTICE_CLOCK_CONFLICT: clientApiErrors.practiceClockConflict,
  QUESTION_NOT_FOUND: clientApiErrors.questionNotFound,
  QUESTION_ALREADY_ANSWERED: clientApiErrors.questionAlreadyAnswered,
  SESSION_VERSION_CONFLICT: clientApiErrors.sessionVersionConflict,
  IDEMPOTENCY_KEY_CONFLICT: clientApiErrors.idempotencyConflict,
  CLIENT_EVENT_ID_CONFLICT: clientApiErrors.clientEventIdConflict,
  WORD_NOT_AVAILABLE_IN_CONTEXT: clientApiErrors.wordNotAvailableInContext,
  WORDBOOK_UNAVAILABLE: clientApiErrors.wordbookUnavailable,
  INSUFFICIENT_POINTS: clientApiErrors.insufficientPoints,
  BUDDY_NOT_AVAILABLE: clientApiErrors.buddyNotAvailable,
  BUDDY_ALREADY_OWNED: clientApiErrors.buddyAlreadyOwned,
  BUDDY_NOT_OWNED: clientApiErrors.buddyNotOwned,
  BUDDY_FORM_NOT_AVAILABLE: clientApiErrors.buddyFormNotAvailable,
  BUDDY_FORM_LOCKED: clientApiErrors.buddyFormLocked,
} as const

const wordbookEntitlementErrorMap: Partial<
  Record<WordbookEntitlementErrorCode, ClientApiErrorDefinition>
> = {
  WORDBOOK_ACCESS_REQUIRED: clientApiErrors.wordbookAccessRequired,
  REDEMPTION_CODE_INVALID: clientApiErrors.redemptionCodeInvalid,
  REDEMPTION_CODE_EXPIRED: clientApiErrors.redemptionCodeExpired,
  ENTITLEMENT_ALREADY_OWNED: clientApiErrors.entitlementAlreadyOwned,
  RATE_LIMITED: clientApiErrors.rateLimited,
  IDEMPOTENCY_KEY_CONFLICT: clientApiErrors.idempotencyConflict,
  INVALID_INPUT: clientApiErrors.invalidRequest,
}

export function clientApiErrorDefinition(error: unknown): ClientApiErrorDefinition {
  if (error instanceof PurchaseError) {
    switch (error.code) {
      case 'PRODUCT_UNAVAILABLE':
        return clientApiErrors.productUnavailable
      case 'ENTITLEMENT_ALREADY_OWNED':
        return clientApiErrors.entitlementAlreadyOwned
      case 'MEMBERSHIP_ACTIVE':
        return clientApiErrors.membershipActive
      case 'PENDING_ORDER':
        return clientApiErrors.pendingOrder
      case 'PAYMENT_SIGNING_FAILED':
        return clientApiErrors.paymentSigningFailed
      case 'ORDER_NOT_FOUND':
        return clientApiErrors.purchaseOrderNotFound
      case 'IDEMPOTENCY_KEY_CONFLICT':
        return clientApiErrors.idempotencyConflict
      case 'ACCOUNT_UNAVAILABLE':
        return clientApiErrors.storeAccountUnavailable
      default:
        return clientApiErrors.invalidRequest
    }
  }
  if (error instanceof ZodError) return clientApiErrors.invalidRequest
  if (error instanceof ClientApiTransportError) {
    return error.definition
  }
  if (error instanceof LearnerIdentityError) {
    return identityErrorMap[error.code] ?? clientApiErrors.internalError
  }
  if (error instanceof LearningFactsError) {
    return learningErrorMap[error.code] ?? clientApiErrors.internalError
  }
  if (error instanceof WordbookEntitlementError) {
    return wordbookEntitlementErrorMap[error.code] ?? clientApiErrors.internalError
  }
  if (error instanceof CardReadingLikeError) return clientApiErrors.invalidRequest
  if (error instanceof ShareChallengeError) {
    switch (error.code) {
      case 'QUESTION_NOT_FOUND':
        return clientApiErrors.questionNotFound
      case 'OWN_SHARE_CHALLENGE':
        return clientApiErrors.ownShareChallenge
      case 'SHARE_CHALLENGE_NOT_FOUND':
        return clientApiErrors.shareChallengeNotFound
      case 'SHARE_CHALLENGE_UNAVAILABLE':
        return clientApiErrors.shareChallengeUnavailable
      default:
        return clientApiErrors.invalidRequest
    }
  }
  if (error instanceof QuestionReportError) {
    if (error.code === 'INVALID_INPUT') return clientApiErrors.invalidRequest
    if (error.code === 'QUESTION_NOT_FOUND') return clientApiErrors.questionNotFound
    if (error.code === 'REPORT_LIMIT_REACHED') return clientApiErrors.reportLimitReached
    if (error.code === 'IDEMPOTENCY_KEY_CONFLICT') return clientApiErrors.idempotencyConflict
    return clientApiErrors.internalError
  }
  if (error instanceof MediaPlaybackError) {
    if (error.code === 'MEDIA_NOT_AVAILABLE') return clientApiErrors.mediaNotAvailable
    if (error.code === 'MEDIA_TEMPORARILY_UNAVAILABLE') {
      return clientApiErrors.mediaTemporarilyUnavailable
    }
    if (error.code === 'RELEASE_REVOKED') return clientApiErrors.releaseRevoked
    if (error.code === 'RATE_LIMITED') return clientApiErrors.rateLimited
  }
  if (error instanceof LearnerProviderError) {
    return error.code === 'UNAVAILABLE'
      ? clientApiErrors.providerUnavailable
      : clientApiErrors.authenticationFailed
  }
  return clientApiErrors.internalError
}

export function clientApiErrorResponse(error: unknown) {
  const definition = clientApiErrorDefinition(error)
  let details: Record<string, unknown> | undefined
  if (error instanceof ClientApiTransportError) {
    details = error.details
  } else if (error instanceof LearningFactsError) {
    if (error.code === 'INVALID_INPUT' && Array.isArray(error.details?.fields)) {
      details = { fields: error.details.fields.filter((field) => typeof field === 'string') }
    } else if (error.code === 'SESSION_TERMINAL' && typeof error.details?.status === 'string') {
      details = { status: error.details.status }
    } else if (error.code === 'SESSION_VERSION_CONFLICT') {
      const session = error.details?.session
      const sessionVersion =
        session && typeof session === 'object' && 'version' in session ? session.version : undefined
      const currentVersion = error.details?.currentVersion ?? sessionVersion
      if (typeof currentVersion === 'number') details = { currentVersion }
    }
  } else if (
    error instanceof QuestionReportError &&
    error.code === 'INVALID_INPUT' &&
    Array.isArray(error.details?.fields)
  ) {
    details = { fields: error.details.fields.filter((field) => typeof field === 'string') }
  } else if (
    error instanceof ShareChallengeError &&
    error.code === 'SHARE_CHALLENGE_UNAVAILABLE' &&
    typeof error.details?.wordbookId === 'string'
  ) {
    details = { wordbookId: error.details.wordbookId }
  } else if (error instanceof MediaPlaybackError && error.retryAfterSeconds) {
    details = { retryAfterSeconds: error.retryAfterSeconds }
  } else if (
    error instanceof WordbookEntitlementError &&
    error.code === 'WORDBOOK_ACCESS_REQUIRED' &&
    typeof error.details?.wordbookId === 'string'
  ) {
    details = { wordbookId: error.details.wordbookId }
  }
  const response = apiError(definition.code, definition.message, definition.status, details)
  rememberClientApiError(response, error)
  response.headers.set('Cache-Control', 'no-store')
  if (error instanceof MediaPlaybackError && error.retryAfterSeconds) {
    response.headers.set('Retry-After', String(error.retryAfterSeconds))
  }
  return response
}

export type ClientCorsConfiguration = { allowedH5Origin?: string }

export function withClientCors<T extends Response>(
  request: Request,
  response: T,
  configuration: ClientCorsConfiguration,
): T {
  const origin = request.headers.get('origin')
  if (origin && origin === configuration.allowedH5Origin) {
    response.headers.set('Access-Control-Allow-Origin', origin)
    response.headers.set('Access-Control-Allow-Credentials', 'true')
    response.headers.append('Vary', 'Origin')
  }
  return response
}

export function assertTrustedH5Origin(
  request: Request,
  configuration: ClientCorsConfiguration,
): void {
  if (
    !configuration.allowedH5Origin ||
    request.headers.get('origin') !== configuration.allowedH5Origin
  ) {
    throw new ClientApiTransportError(clientApiErrors.authenticationFailed)
  }
}

export function clientCorsPreflight(
  request: Request,
  configuration: ClientCorsConfiguration,
): Response {
  const response = new Response(null, { status: 204 })
  const origin = request.headers.get('origin')
  if (origin !== configuration.allowedH5Origin) return response
  response.headers.set('Access-Control-Allow-Origin', origin)
  response.headers.set('Access-Control-Allow-Credentials', 'true')
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  response.headers.set(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, Idempotency-Key, X-Client-Platform, X-Client-Version',
  )
  response.headers.set('Access-Control-Max-Age', '600')
  response.headers.set('Vary', 'Origin')
  return response
}
