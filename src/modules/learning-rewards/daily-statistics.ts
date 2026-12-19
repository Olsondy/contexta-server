import { sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { learningDailyGoalHistory } from '@/db/schema/learning-daily-goal-history'
import { learningDailyQuestionClaims } from '@/db/schema/learning-rewards'
import { getSystemTimeZone } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'
import { assertBusinessCalendar } from '@/modules/learning-facts/calendar-state'
import { readGoalHistory } from './goal-plan-repository'

export type DailyQuestionStatistics = {
  date: string
  handledQuestionCount: number
  goalReached: boolean | null
  goalPlan?: Awaited<ReturnType<typeof readGoalHistory>>[number]
}

export async function readDailyQuestionStatistics(
  handle: DbTransaction | typeof db,
  accountId: string,
  dates: readonly string[],
  at: Date,
): Promise<DailyQuestionStatistics[]> {
  await assertBusinessCalendar(handle)
  if (dates.length === 0) return []
  // A single statement keeps goal history and accepted question counts in one snapshot.
  // The latest goal before each business day ends applies, including explicit closures.
  const rows = await handle.execute<DailyQuestionStatistics>(sql`
    with days(date) as (values ${sql.join(
      dates.map((date) => sql`(${date}::date)`),
      sql`, `,
    )})
    select to_char(days.date, 'YYYY-MM-DD') as date,
      handled.total as "handledQuestionCount",
      case when goal.question_count is null then null
        else handled.total >= goal.question_count end as "goalReached"
    from days
    cross join lateral (
      select count(*)::int as total from ${learningDailyQuestionClaims}
      where ${learningDailyQuestionClaims.accountId} = ${accountId}
        and ${learningDailyQuestionClaims.activityDate} = days.date
    ) handled
    left join lateral (
      select ${learningDailyGoalHistory.questionCount} as question_count
      from ${learningDailyGoalHistory}
      where ${learningDailyGoalHistory.accountId} = ${accountId}
        and ${learningDailyGoalHistory.changedAt} <= ${at.toISOString()}::timestamptz
        and ${learningDailyGoalHistory.changedAt} < ((days.date + 1)::timestamp at time zone ${getSystemTimeZone()})
      order by ${learningDailyGoalHistory.changedAt} desc, ${learningDailyGoalHistory.id} desc
      limit 1
    ) goal on true
    order by days.date
  `)
  const history = await readGoalHistory(handle, accountId, dates, at)
  return Array.from(rows).map((row) => ({
    ...row,
    goalPlan: history.find((day) => day.date === row.date && day.mode === 'threePart'),
  }))
}
