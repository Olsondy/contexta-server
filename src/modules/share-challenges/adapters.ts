import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type { ShareChallengeRepository } from '@/modules/share-challenges/repository'

/** Irreversible closure unlinks the sharer; tokens and aggregate counters stay (ADR 0103). */
export function createShareChallengeClosureParticipant(
  repository: Pick<ShareChallengeRepository, 'anonymizeSharer'>,
): ClosureParticipant {
  return {
    key: 'share-challenges',
    finalize: async ({ accountId }) => repository.anonymizeSharer(accountId),
  }
}
