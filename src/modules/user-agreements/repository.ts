import { and, desc, eq } from 'drizzle-orm'
import { db } from '@/db/client'
import { userAgreementAcceptances } from '@/db/schema'

export type UserAgreementAcceptanceSource = 'login' | 'prompt'

export type UserAgreementAcceptanceRepository = {
  /** The most recently accepted version and whether `version` itself has been accepted. */
  readAcceptance(
    accountId: string,
    version: string,
  ): Promise<{ latestVersion: string | null; acceptedVersion: boolean }>
  /** Records an acceptance; accepting the same version again keeps the first record. */
  recordAcceptance(input: {
    accountId: string
    version: string
    source: UserAgreementAcceptanceSource
    at: Date
  }): Promise<void>
  deleteAccountAcceptances(accountId: string): Promise<void>
}

export function createDrizzleUserAgreementAcceptanceRepository(): UserAgreementAcceptanceRepository {
  return {
    async readAcceptance(accountId, version) {
      const [latest] = await db
        .select({ version: userAgreementAcceptances.version })
        .from(userAgreementAcceptances)
        .where(eq(userAgreementAcceptances.accountId, accountId))
        .orderBy(desc(userAgreementAcceptances.acceptedAt), desc(userAgreementAcceptances.version))
        .limit(1)
      if (!latest) return { latestVersion: null, acceptedVersion: false }
      if (latest.version === version) return { latestVersion: version, acceptedVersion: true }
      const [exact] = await db
        .select({ version: userAgreementAcceptances.version })
        .from(userAgreementAcceptances)
        .where(
          and(
            eq(userAgreementAcceptances.accountId, accountId),
            eq(userAgreementAcceptances.version, version),
          ),
        )
        .limit(1)
      return { latestVersion: latest.version, acceptedVersion: Boolean(exact) }
    },
    async recordAcceptance(input) {
      await db
        .insert(userAgreementAcceptances)
        .values({
          accountId: input.accountId,
          version: input.version,
          source: input.source,
          acceptedAt: input.at,
        })
        .onConflictDoNothing()
    },
    async deleteAccountAcceptances(accountId) {
      await db
        .delete(userAgreementAcceptances)
        .where(eq(userAgreementAcceptances.accountId, accountId))
    },
  }
}
