import type { Sql } from 'postgres'
import { createDrizzleLearnerAccountRepository } from '@/modules/learner-identity/repository'

/** Execute the real SQL closure functions in the test's private schema, never public. */
export function createIsolatedLearnerRepository(sql: Sql) {
  return {
    ...createDrizzleLearnerAccountRepository(),
    async finalizeIdentityClosure(requestId: string, closedAt: Date) {
      const [result] = await sql<
        { completed: boolean }[]
      >`select finalize_learner_identity_closure(${requestId}::uuid,${closedAt.toISOString()}::timestamptz) as completed`
      return result?.completed ?? false
    },
    async pruneExpiredRecords(cutoff: Date) {
      const [result] = await sql<
        { deleted_count: number }[]
      >`select prune_learner_identity_records(${cutoff.toISOString()}::timestamptz) as deleted_count`
      return result?.deleted_count ?? 0
    },
  }
}
