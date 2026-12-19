import { and, eq, gte, lt, sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { learningEvents } from '@/db/schema/learning-facts'
import { learningRewardTransactions } from '@/db/schema/learning-rewards'
import { businessDate, businessDayBounds } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'

/** Keep historical repeat grants in the daily cap even when a timezone migration merges days. */
export async function readDailyRepeatXp(
  handle: DbTransaction | typeof db,
  accountId: string,
  at: Date,
): Promise<number> {
  const { start, end } = businessDayBounds(businessDate(at))
  const [row] = await handle
    .select({
      total: sql<number>`coalesce(sum(${learningRewardTransactions.amount}), 0)::int`,
    })
    .from(learningRewardTransactions)
    .innerJoin(learningEvents, eq(learningEvents.id, learningRewardTransactions.sourceId))
    .where(
      and(
        eq(learningRewardTransactions.accountId, accountId),
        eq(learningRewardTransactions.unit, 'xp'),
        eq(learningRewardTransactions.sourceType, 'learningEvent'),
        gte(learningRewardTransactions.occurredAt, start),
        lt(learningRewardTransactions.occurredAt, end),
        sql`exists (
        select 1 from learning_events prior
        where prior.account_id = ${accountId}
          and prior.question_id = ${learningEvents.questionId}
          and prior.type in ('answer', 'reveal')
          and prior.occurred_at < ${learningEvents.occurredAt}
      )`,
      ),
    )
  return row?.total ?? 0
}
