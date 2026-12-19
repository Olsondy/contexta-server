import { and, eq } from 'drizzle-orm'
import { learningBadgeDefinitions } from '@/db/schema/badge-definitions'
import { learningRewardBadges } from '@/db/schema/learning-rewards'
import type { DbTransaction } from '@/modules/audit/service'
import {
  lockBadgeConfiguration,
  readBadgeCatalog,
} from '@/modules/learning-rewards/badge-catalog-repository'
import type { RewardBadgeId } from '@/modules/learning-rewards/badge-registry'
import { defaultBadgeDefinitions } from './badge-definition'

/** Caller owns the transaction. Only the successful insert is a new award. */
export async function grantBadge(
  tx: DbTransaction,
  accountId: string,
  badgeId: RewardBadgeId,
  grantedAt: Date,
): Promise<boolean> {
  await lockBadgeConfiguration(tx, 'read')
  const [definition] = await tx
    .select()
    .from(learningBadgeDefinitions)
    .where(eq(learningBadgeDefinitions.id, badgeId))
    .limit(1)
  if (
    definition?.enabled === false ||
    (!definition && !defaultBadgeDefinitions.some((entry) => entry.id === badgeId))
  )
    return false
  const inserted = await tx
    .insert(learningRewardBadges)
    .values({ accountId, badgeId, grantedAt })
    .onConflictDoNothing()
    .returning({ badgeId: learningRewardBadges.badgeId })
  if (inserted.length && definition && !definition.hasBeenGranted) {
    await tx
      .update(learningBadgeDefinitions)
      .set({ hasBeenGranted: true })
      .where(
        and(
          eq(learningBadgeDefinitions.id, badgeId),
          eq(learningBadgeDefinitions.hasBeenGranted, false),
        ),
      )
  }
  return inserted.length > 0
}

/** Identity creation and welcome ownership commit together, without a login notification. */
export async function grantAccountWelcome(tx: DbTransaction, accountId: string, createdAt: Date) {
  await lockBadgeConfiguration(tx, 'read')
  const catalog = await readBadgeCatalog(tx)
  let welcomeGranted = false
  for (const definition of catalog) {
    if (!definition.enabled || definition.action !== 'accountCreated') continue
    const granted = await grantBadge(tx, accountId, definition.id, createdAt)
    if (definition.id === 'accountWelcome') welcomeGranted = granted
  }
  return welcomeGranted
}
