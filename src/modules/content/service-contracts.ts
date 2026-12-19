import type { AdminRole } from '@/modules/auth/roles'

export type ContentErrorCode =
  | 'INSUFFICIENT_PERMISSION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_STATE'
  | 'VALIDATION_FAILED'

export class ContentServiceError extends Error {
  constructor(
    message: string,
    readonly code: ContentErrorCode,
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message)
    this.name = 'ContentServiceError'
  }
}

export type ContentActor = {
  adminUserId: string
  role: AdminRole
  requestId?: string
}
