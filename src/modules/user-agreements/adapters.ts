import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type { UserAgreementAcceptanceRepository } from '@/modules/user-agreements/repository'

/** Irreversible account closure deletes the account's agreement acceptances (ADR 0102, ADR 0026). */
export function createUserAgreementClosureParticipant(
  repository: Pick<UserAgreementAcceptanceRepository, 'deleteAccountAcceptances'>,
): ClosureParticipant {
  return {
    key: 'user-agreement-acceptances',
    finalize: async ({ accountId }) => repository.deleteAccountAcceptances(accountId),
  }
}
