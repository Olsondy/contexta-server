import { createHash, timingSafeEqual } from 'node:crypto'

const pkceValuePattern = /^[A-Za-z0-9_-]{43,128}$/u
const pkceChallengePattern = /^[A-Za-z0-9_-]{43}$/u

export function isValidPkceChallenge(value: string): boolean {
  return pkceChallengePattern.test(value)
}

export function createPkceS256Challenge(verifier: string): string | null {
  if (!pkceValuePattern.test(verifier)) return null
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

export function verifyPkceS256(verifier: string, expectedChallenge: string): boolean {
  const challenge = createPkceS256Challenge(verifier)
  if (!challenge || !isValidPkceChallenge(expectedChallenge)) return false
  return timingSafeEqual(Buffer.from(challenge), Buffer.from(expectedChallenge))
}
