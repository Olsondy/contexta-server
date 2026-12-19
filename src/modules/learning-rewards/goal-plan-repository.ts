import { and, desc, eq, gt, lt, lte, sql } from 'drizzle-orm'
import { learnerAccounts } from '@/db/schema/learner-identity'
import {
  learningGoalAchievements,
  learningGoalConfiguration,
  learningGoalPlanHistory,
  learningGoalPlans,
  learningGoalPresets,
  learningGoalWordDays,
  learningPracticeIntervals,
} from '@/db/schema/learning-goal-plans'
import { learningDailyGoals, learningDailyQuestionClaims } from '@/db/schema/learning-rewards'
import { businessDate, businessDayBounds, getSystemTimeZone } from '@/lib/business-calendar'
import type { DbHandle, DbTransaction } from '@/modules/audit/service'
import { LearningFactsError } from '@/modules/learning-facts/domain'
import { defaultGoalMapping, defaultGoalPresets, intervalSeconds } from './goal-plan-definition'

export async function goalConfiguration(tx: DbTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('goal-configuration',0))`)
  const [existing] = await tx
    .select()
    .from(learningGoalConfiguration)
    .where(eq(learningGoalConfiguration.id, 1))
  if (existing) return existing
  await tx.insert(learningGoalPresets).values(defaultGoalPresets).onConflictDoNothing()
  const [created] = await tx
    .insert(learningGoalConfiguration)
    .values({ id: 1, mapping: defaultGoalMapping })
    .returning()
  if (!created) throw new Error('Goal configuration initialization failed')
  return created
}
export async function requireGoalAccount(tx: DbTransaction, accountId: string) {
  const [account] = await tx
    .select()
    .from(learnerAccounts)
    .where(eq(learnerAccounts.id, accountId))
    .for('share')
  if (account?.status !== 'active')
    throw new LearningFactsError('账户当前不可用', 'ACCOUNT_UNAVAILABLE')
  return account
}
export async function goalProgress(handle: DbHandle, accountId: string, date: string) {
  const { start, end } = businessDayBounds(date)
  const [[questions], [words], intervals] = await Promise.all([
    handle
      .select({ count: sql<number>`count(*)::int` })
      .from(learningDailyQuestionClaims)
      .where(
        and(
          eq(learningDailyQuestionClaims.accountId, accountId),
          eq(learningDailyQuestionClaims.activityDate, date),
        ),
      ),
    handle
      .select({ count: sql<number>`count(*)::int` })
      .from(learningGoalWordDays)
      .where(
        and(eq(learningGoalWordDays.accountId, accountId), eq(learningGoalWordDays.date, date)),
      ),
    handle
      .select()
      .from(learningPracticeIntervals)
      .where(
        and(
          eq(learningPracticeIntervals.accountId, accountId),
          lt(learningPracticeIntervals.startedAt, end),
          gt(learningPracticeIntervals.endedAt, start),
        ),
      ),
  ])
  return {
    questions: questions?.count ?? 0,
    words: words?.count ?? 0,
    seconds: intervalSeconds(intervals, start, end),
  }
}
export async function goalHistoryAt(handle: DbHandle, accountId: string, date: string, at: Date) {
  const [history] = await handle
    .select()
    .from(learningGoalPlanHistory)
    .where(
      and(
        eq(learningGoalPlanHistory.accountId, accountId),
        lt(learningGoalPlanHistory.changedAt, businessDayBounds(date).end),
        lte(learningGoalPlanHistory.changedAt, at),
      ),
    )
    .orderBy(desc(learningGoalPlanHistory.changedAt), desc(learningGoalPlanHistory.sequence))
    .limit(1)
  return history
}
export async function readGoalPlan(handle: DbHandle, accountId: string, at: Date) {
  const date = businessDate(at)
  const [[account], [plan], [legacy], [achievement], progress] = await Promise.all([
    handle
      .select({ onboarding: learnerAccounts.goalOnboarding })
      .from(learnerAccounts)
      .where(eq(learnerAccounts.id, accountId)),
    handle.select().from(learningGoalPlans).where(eq(learningGoalPlans.accountId, accountId)),
    handle.select().from(learningDailyGoals).where(eq(learningDailyGoals.accountId, accountId)),
    handle
      .select()
      .from(learningGoalAchievements)
      .where(
        and(
          eq(learningGoalAchievements.accountId, accountId),
          eq(learningGoalAchievements.date, date),
        ),
      ),
    goalProgress(handle, accountId, date),
  ])
  const targets = plan?.targets ?? null
  const enabled = plan?.enabled ?? Boolean(legacy)
  const satisfied =
    !!targets &&
    enabled &&
    progress.questions >= targets.questions &&
    progress.words >= targets.words &&
    progress.seconds >= targets.minutes * 60
  return {
    mode: plan ? ('threePart' as const) : ('legacy' as const),
    onboarding: plan ? ('completed' as const) : (account?.onboarding ?? 'exempt'),
    targets,
    enabled,
    legacyQuestionCount: legacy?.questionCount ?? null,
    date,
    timezone: getSystemTimeZone(),
    progress,
    satisfied,
    achievement: achievement
      ? { at: achievement.achievedAt.toISOString(), reason: achievement.reason }
      : null,
  }
}
export async function recordGoalAchievement(
  tx: DbTransaction,
  accountId: string,
  at: Date,
  reason: 'practice' | 'adjustment' | 'reenabled',
  date = businessDate(at),
) {
  const [current] = await tx
    .select({ enabled: learningGoalPlans.enabled, targets: learningGoalPlans.targets })
    .from(learningGoalPlans)
    .where(eq(learningGoalPlans.accountId, accountId))
  if (!current?.enabled) return false
  const history = date === businessDate(at) ? current : await goalHistoryAt(tx, accountId, date, at)
  if (!history?.enabled) return false
  const progress = await goalProgress(tx, accountId, date)
  if (
    progress.questions < history.targets.questions ||
    progress.words < history.targets.words ||
    progress.seconds < history.targets.minutes * 60
  )
    return false
  const created = await tx
    .insert(learningGoalAchievements)
    .values({ accountId, date, achievedAt: at, reason })
    .onConflictDoNothing()
    .returning()
  return created.length > 0
}
export async function readGoalHistory(
  handle: DbHandle,
  accountId: string,
  dates: readonly string[],
  at: Date,
) {
  return Promise.all(
    dates.map(async (date) => {
      const [history, [achievement], progress] = await Promise.all([
        goalHistoryAt(handle, accountId, date, at),
        handle
          .select()
          .from(learningGoalAchievements)
          .where(
            and(
              eq(learningGoalAchievements.accountId, accountId),
              eq(learningGoalAchievements.date, date),
            ),
          ),
        goalProgress(handle, accountId, date),
      ])
      return {
        date,
        mode: history ? ('threePart' as const) : ('legacy' as const),
        targets: history?.targets ?? null,
        enabled: history?.enabled ?? false,
        progress,
        achievement: achievement
          ? { at: achievement.achievedAt.toISOString(), reason: achievement.reason }
          : null,
      }
    }),
  )
}
