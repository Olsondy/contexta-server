import type {
  ReleaseActivationParticipant,
  ReleaseRevocationParticipant,
} from '@/modules/content/release/service'
import type { ClosureParticipant, LearnerActivitySummaryReader } from '@/modules/learner-identity'
import type { LearningFactsRepository } from '@/modules/learning-facts/repository'

export function createLearningFactsReleaseActivationParticipant(
  repository: LearningFactsRepository,
): ReleaseActivationParticipant {
  return async (input, tx) =>
    repository.supersedeChangedRevisions(
      {
        wordbookId: input.wordbookId,
        revisionChanges: input.revisionChanges,
        at: input.activatedAt,
      },
      tx,
    )
}

export function createLearningFactsReleaseRevocationParticipant(
  repository: LearningFactsRepository,
): ReleaseRevocationParticipant {
  return async (input, tx) => repository.revokeRelease(input, tx)
}

export function createLearningFactsClosureParticipant(
  repository: LearningFactsRepository,
): ClosureParticipant {
  return {
    key: 'learning-facts',
    finalize: async ({ accountId }) => repository.anonymizeAccount(accountId),
  }
}

export function createLearningFactsActivitySummaryReader(
  repository: LearningFactsRepository,
): LearnerActivitySummaryReader {
  return { readByAccountIds: (accountIds) => repository.readActivitySummaries(accountIds) }
}
