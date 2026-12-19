import { eq, sql } from 'drizzle-orm'
import {
  learningBuddyFormUnlocks,
  learningBuddyOwnership,
  learningRewardTransactions,
} from '@/db/schema/learning-rewards'
import type { DbTransaction } from '@/modules/audit/service'
import { lockBusinessCalendar } from '@/modules/learning-facts/calendar-state'
import {
  accountLevelForXp,
  type BuddyProgression,
} from '@/modules/learning-rewards/buddy-progression'
import { lockProgressionConfiguration } from '@/modules/learning-rewards/progression-repository'

export async function lockRewardAccount(tx: DbTransaction, accountId: string) {
  await lockBusinessCalendar(tx)
  await lockProgressionConfiguration(tx)
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`learning-reward:${accountId}`}, 0))`,
  )
}

/** Caller holds the reward account lock; XP grants and unlocks share the same transaction. */
export async function synchronizeBuddyFormUnlocks(
  tx: DbTransaction,
  accountId: string,
  progression: BuddyProgression,
  at: Date,
): Promise<number | null> {
  if (progression.levels.length === 0) return accountLevelForXp(progression, 0)
  const [totals] = await tx
    .select({ xp: sql<number>`coalesce(sum(${learningRewardTransactions.amount}), 0)::int` })
    .from(learningRewardTransactions)
    .where(
      sql`${learningRewardTransactions.accountId} = ${accountId} and ${learningRewardTransactions.unit} = 'xp'`,
    )
  const xpTotal = totals?.xp ?? 0
  const accountLevel = accountLevelForXp(progression, xpTotal)
  if (accountLevel === null || progression.forms.length === 0) return accountLevel
  const owned = await tx
    .select({ buddyId: learningBuddyOwnership.buddyId })
    .from(learningBuddyOwnership)
    .where(eq(learningBuddyOwnership.accountId, accountId))
  const ownedIds = new Set(owned.map((item) => item.buddyId))
  const eligible = progression.forms.filter(
    (form) => ownedIds.has(form.buddyId) && form.requiredLevel <= accountLevel,
  )
  if (eligible.length > 0) {
    await tx
      .insert(learningBuddyFormUnlocks)
      .values(
        eligible.map((form) => ({
          accountId,
          buddyId: form.buddyId,
          formId: form.formId,
          unlockedAt: at,
          accountLevel,
          xpTotal,
        })),
      )
      .onConflictDoNothing()
  }
  return accountLevel
}
