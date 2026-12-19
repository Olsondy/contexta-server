import type {
  LearnerAccount,
  LearnerAccountCapability,
  LearnerAccountStatus,
} from '@/modules/learner-identity/contracts'

export type LearnerIdentityErrorCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_RESTRICTED'
  | 'ACCOUNT_CLOSURE_PENDING'
  | 'IDENTITY_CONFLICT'
  | 'INVALID_INPUT'
  | 'AUTHENTICATION_FAILED'
  | 'SESSION_EXPIRED'
  | 'OAUTH_STATE_INVALID'
  | 'OAUTH_TRANSACTION_EXPIRED'
  | 'OAUTH_CALLBACK_REPLAYED'
  | 'HANDOFF_INVALID'
  | 'HANDOFF_EXPIRED'
  | 'HANDOFF_REPLAYED'
  | 'REFRESH_TOKEN_REUSED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'PHONE_ALREADY_BOUND'
  | 'INSUFFICIENT_PERMISSION'
  | 'INVALID_STATE'
  | 'SESSION_NOT_FOUND'
  | 'REAUTHENTICATION_REQUIRED'
  | 'CLOSURE_INVALID'
  | 'AVATAR_UPLOAD_NOT_AVAILABLE'
  | 'AVATAR_IMAGE_INVALID'
  | 'AVATAR_RATE_LIMITED'
  | 'AVATAR_STORAGE_UNAVAILABLE'
  | 'AVATAR_NOT_FOUND'

export class LearnerIdentityError extends Error {
  constructor(
    message: string,
    readonly code: LearnerIdentityErrorCode,
  ) {
    super(message)
    this.name = 'LearnerIdentityError'
  }
}

const allowedStatuses: Record<LearnerAccountCapability, readonly LearnerAccountStatus[]> = {
  ordinaryAccess: ['active'],
  closureReauth: ['active', 'suspended'],
  closureAction: ['closurePending'],
}

export function assertLearnerCapability(
  account: LearnerAccount,
  capability: LearnerAccountCapability,
): void {
  if (!allowedStatuses[capability].includes(account.status)) {
    if (account.status === 'closurePending') {
      throw new LearnerIdentityError(
        '账户正在等待关闭，只能执行关闭流程操作',
        'ACCOUNT_CLOSURE_PENDING',
      )
    }
    throw new LearnerIdentityError('当前账户状态不允许执行该操作', 'ACCOUNT_RESTRICTED')
  }
}
