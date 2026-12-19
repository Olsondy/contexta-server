/** Opaque share token: 16 random bytes in base64url, so links cannot be guessed or enumerated. */
export const shareChallengeTokenPattern = /^[A-Za-z0-9_-]{22}$/u

/** ADR 0103: hide question accuracy until at least this many challenge answers exist. */
export const shareChallengeAccuracyMinimumAnswers = 20

export type ShareChallengeErrorCode =
  | 'INVALID_INPUT'
  | 'QUESTION_NOT_FOUND'
  | 'OWN_SHARE_CHALLENGE'
  | 'SHARE_CHALLENGE_NOT_FOUND'
  | 'SHARE_CHALLENGE_UNAVAILABLE'

export class ShareChallengeError extends Error {
  constructor(
    message: string,
    readonly code: ShareChallengeErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ShareChallengeError'
  }
}
