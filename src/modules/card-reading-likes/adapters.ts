import type { CardReadingLikeRepository } from '@/modules/card-reading-likes/repository'
import type { ClosureParticipant } from '@/modules/learner-identity/closure'

/** Irreversible account closure deletes the account's card reading likes (ADR 0097, ADR 0026). */
export function createCardReadingLikeClosureParticipant(
  repository: Pick<CardReadingLikeRepository, 'deleteAccountLikes'>,
): ClosureParticipant {
  return {
    key: 'card-reading-likes',
    finalize: async ({ accountId }) => repository.deleteAccountLikes(accountId),
  }
}
