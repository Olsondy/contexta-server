import type { ClosureParticipant } from '@/modules/learner-identity/closure'
import type { QuestionReportRepository } from '@/modules/question-reports/repository'

/** Irreversible account closure clears report notes and the account link (ADR 0094, ADR 0026). */
export function createQuestionReportClosureParticipant(
  repository: Pick<QuestionReportRepository, 'anonymizeAccount'>,
): ClosureParticipant {
  return {
    key: 'question-reports',
    finalize: async ({ accountId }) => repository.anonymizeAccount(accountId),
  }
}
