import { sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { wordbooks } from '@/db/schema/content'
import {
  learningEvents,
  learningTrainingSessions,
  learningWordCompletions,
} from '@/db/schema/learning-facts'
import {
  learningDailyQuestionClaims,
  learningRewardTransactions,
} from '@/db/schema/learning-rewards'
import { businessDate, getSystemTimeZone } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'
import { assertBusinessCalendar } from '@/modules/learning-facts/calendar-state'

export type TodayWordbookSummary = {
  wordbookId: string
  name: string
  handledQuestionCount: number
  completedWordCount: number
  xpGranted: number
  pointsGranted: number
  lastActivityAt: Date
}

export type TodaySummary = {
  date: string
  timezone: string
  handledQuestionCount: number
  xpGranted: number
  pointsGranted: number
  wordbooks: TodayWordbookSummary[]
}

type TodaySummaryRow = {
  handledQuestionCount: number
  xpGranted: number
  pointsGranted: number
  wordbooks: Array<Omit<TodayWordbookSummary, 'lastActivityAt'> & { lastActivityAtMs: number }>
}

export async function readTodaySummary(
  handle: DbTransaction | typeof db,
  accountId: string,
  at: Date,
): Promise<TodaySummary> {
  await assertBusinessCalendar(handle)
  const date = businessDate(at)
  const inDay = (column: unknown) =>
    sql`${column} >= (${date}::date::timestamp at time zone ${getSystemTimeZone()})
      and ${column} < ((${date}::date + 1)::timestamp at time zone ${getSystemTimeZone()})`
  // A single statement keeps the account totals and the per-Wordbook split in one snapshot.
  // A claimed question belongs to the Wordbook of the event that first handled it that day.
  const rows = await handle.execute<TodaySummaryRow>(sql`
    with activity as (
      select ${learningTrainingSessions.wordbookId} as wordbook_id,
        max(${learningEvents.occurredAt}) as last_activity_at
      from ${learningEvents}
      inner join ${learningTrainingSessions}
        on ${learningTrainingSessions.id} = ${learningEvents.sessionId}
      where ${learningEvents.accountId} = ${accountId}
        and ${learningEvents.type} in ('answer', 'reveal')
        and ${inDay(learningEvents.occurredAt)}
      group by ${learningTrainingSessions.wordbookId}
    ), handled as (
      select ${learningTrainingSessions.wordbookId} as wordbook_id, count(*)::int as total
      from ${learningDailyQuestionClaims}
      inner join ${learningEvents}
        on ${learningEvents.id} = ${learningDailyQuestionClaims.firstEventId}
      inner join ${learningTrainingSessions}
        on ${learningTrainingSessions.id} = ${learningEvents.sessionId}
      where ${learningDailyQuestionClaims.accountId} = ${accountId}
        and ${learningDailyQuestionClaims.activityDate} = ${date}::date
      group by ${learningTrainingSessions.wordbookId}
    ), xp as (
      select ${learningTrainingSessions.wordbookId} as wordbook_id,
        sum(${learningRewardTransactions.amount})::int as total
      from ${learningRewardTransactions}
      inner join ${learningEvents}
        on ${learningEvents.id} = ${learningRewardTransactions.sourceId}
      inner join ${learningTrainingSessions}
        on ${learningTrainingSessions.id} = ${learningEvents.sessionId}
      where ${learningRewardTransactions.accountId} = ${accountId}
        and ${learningRewardTransactions.unit} = 'xp'
        and ${learningRewardTransactions.sourceType} = 'learningEvent'
        and ${inDay(learningRewardTransactions.occurredAt)}
      group by ${learningTrainingSessions.wordbookId}
    ), points as (
      select ${learningWordCompletions.wordbookId} as wordbook_id,
        sum(${learningRewardTransactions.amount})::int as total
      from ${learningRewardTransactions}
      inner join ${learningWordCompletions}
        on ${learningWordCompletions.id} = ${learningRewardTransactions.sourceId}
      where ${learningRewardTransactions.accountId} = ${accountId}
        and ${learningRewardTransactions.unit} = 'points'
        and ${learningRewardTransactions.amount} > 0
        and ${learningRewardTransactions.sourceType} = 'wordCompletion'
        and ${inDay(learningRewardTransactions.occurredAt)}
      group by ${learningWordCompletions.wordbookId}
    ), completed as (
      select ${learningWordCompletions.wordbookId} as wordbook_id, count(*)::int as total
      from ${learningWordCompletions}
      where ${learningWordCompletions.accountId} = ${accountId}
        and ${inDay(learningWordCompletions.firstCompletedAt)}
      group by ${learningWordCompletions.wordbookId}
    )
    select
      (select count(*)::int from ${learningDailyQuestionClaims}
        where ${learningDailyQuestionClaims.accountId} = ${accountId}
          and ${learningDailyQuestionClaims.activityDate} = ${date}::date
      ) as "handledQuestionCount",
      (select coalesce(sum(${learningRewardTransactions.amount}), 0)::int
        from ${learningRewardTransactions}
        where ${learningRewardTransactions.accountId} = ${accountId}
          and ${learningRewardTransactions.unit} = 'xp'
          and ${inDay(learningRewardTransactions.occurredAt)}
      ) as "xpGranted",
      (select coalesce(sum(${learningRewardTransactions.amount}), 0)::int
        from ${learningRewardTransactions}
        where ${learningRewardTransactions.accountId} = ${accountId}
          and ${learningRewardTransactions.unit} = 'points'
          and ${learningRewardTransactions.amount} > 0
          and ${inDay(learningRewardTransactions.occurredAt)}
      ) as "pointsGranted",
      (select coalesce(json_agg(json_build_object(
          'wordbookId', activity.wordbook_id,
          'name', ${wordbooks.name},
          'handledQuestionCount', coalesce(handled.total, 0),
          'completedWordCount', coalesce(completed.total, 0),
          'xpGranted', coalesce(xp.total, 0),
          'pointsGranted', coalesce(points.total, 0),
          'lastActivityAtMs', floor(extract(epoch from activity.last_activity_at) * 1000)
        ) order by activity.last_activity_at desc, activity.wordbook_id), '[]'::json)
        from activity
        inner join ${wordbooks} on ${wordbooks.id} = activity.wordbook_id
        left join handled on handled.wordbook_id = activity.wordbook_id
        left join xp on xp.wordbook_id = activity.wordbook_id
        left join points on points.wordbook_id = activity.wordbook_id
        left join completed on completed.wordbook_id = activity.wordbook_id
      ) as wordbooks
  `)
  const [row] = Array.from(rows)
  if (!row) throw new TypeError('Today summary query returned no row')
  return {
    date,
    timezone: getSystemTimeZone(),
    handledQuestionCount: row.handledQuestionCount,
    xpGranted: row.xpGranted,
    pointsGranted: row.pointsGranted,
    wordbooks: row.wordbooks.map(({ lastActivityAtMs, ...wordbook }) => ({
      ...wordbook,
      lastActivityAt: new Date(lastActivityAtMs),
    })),
  }
}
