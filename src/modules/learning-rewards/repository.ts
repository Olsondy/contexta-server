import { and, asc, countDistinct, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { learningBadgeWordbookCompletions } from '@/db/schema/badge-completions'
import {
  learningEvents,
  learningTrainingSessions,
  learningWordCompletions,
} from '@/db/schema/learning-facts'
import {
  learningDailyGoals,
  learningDailyQuestionClaims,
  learningRewardBadges,
  learningRewardRules,
  learningRewardTransactions,
} from '@/db/schema/learning-rewards'
import { businessDate, getSystemTimeZone } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'
import {
  lockBadgeConfiguration,
  readBadgeCatalog,
} from '@/modules/learning-rewards/badge-catalog-repository'
import type { BadgeDefinition } from '@/modules/learning-rewards/badge-definition'
import { grantBadge } from '@/modules/learning-rewards/badge-grants'
import type { RewardBadgeId } from '@/modules/learning-rewards/badge-registry'
import { projectAccountLevel } from '@/modules/learning-rewards/buddy-progression'
import { readBuddyProgression } from '@/modules/learning-rewards/progression-repository'
import { readDailyRepeatXp } from '@/modules/learning-rewards/repeat-xp'
import {
  type RewardRuleCode,
  rewardRuleCodes,
  type XpQuestionType,
} from '@/modules/learning-rewards/rule-registry'

import { quoteQuestionXp, readXpRules } from '@/modules/learning-rewards/xp-rules'

type Handle = DbTransaction | typeof db

export type { RewardBadgeId } from '@/modules/learning-rewards/badge-registry'

export type FixedRewardOutcome = {
  eventXpGranted: number
  completionPointsGranted: number
  badgesGranted: RewardBadgeId[]
  goalReachedByEvent: boolean
}

export type DailyRewardProgress = {
  date: string
  timezone: string
  goalQuestionCount: number | null
  handledQuestionCount: number
  goalReached: boolean
}

export type RewardSnapshot = {
  xpTotal: number
  pointsBalance: number
  daily: DailyRewardProgress
}

export type PracticeDaySummary = {
  currentStreak: number
  longestStreak: number
  totalDays: number
  lastCompletedDate: string | null
}

async function activeRules(
  handle: Handle,
): Promise<Map<RewardRuleCode, { amount: number; thresholdPercent: number | null }>> {
  const rows = await handle
    .select()
    .from(learningRewardRules)
    .where(inArray(learningRewardRules.eventCode, [...rewardRuleCodes]))
  const rules = new Map<RewardRuleCode, { amount: number; thresholdPercent: number | null }>()
  for (const row of rows) {
    if (row.enabled && rewardRuleCodes.includes(row.eventCode as RewardRuleCode)) {
      rules.set(row.eventCode as RewardRuleCode, {
        amount: row.amount,
        thresholdPercent: row.thresholdPercent,
      })
    }
  }
  return rules
}

async function addGrant(
  tx: DbTransaction,
  input: {
    accountId: string
    unit: 'xp' | 'points'
    amount: number
    reason: string
    sourceType: 'learningEvent' | 'wordCompletion'
    sourceId: string
    occurredAt: Date
  },
) {
  if (input.amount <= 0) return
  await tx.insert(learningRewardTransactions).values(input).onConflictDoNothing()
}

export async function readDailyRewardProgress(
  handle: Handle,
  accountId: string,
  at: Date,
): Promise<DailyRewardProgress> {
  const date = businessDate(at)
  const [[goal], [handled]] = await Promise.all([
    handle
      .select({ questionCount: learningDailyGoals.questionCount })
      .from(learningDailyGoals)
      .where(eq(learningDailyGoals.accountId, accountId))
      .limit(1),
    handle
      .select({ total: sql<number>`count(*)::int` })
      .from(learningDailyQuestionClaims)
      .where(
        and(
          eq(learningDailyQuestionClaims.accountId, accountId),
          eq(learningDailyQuestionClaims.activityDate, date),
        ),
      ),
  ])
  const goalQuestionCount = goal?.questionCount ?? null
  const handledQuestionCount = handled?.total ?? 0
  return {
    date,
    timezone: getSystemTimeZone(),
    goalQuestionCount,
    handledQuestionCount,
    goalReached: goalQuestionCount !== null && handledQuestionCount >= goalQuestionCount,
  }
}

export async function readRewardSnapshot(
  handle: Handle,
  accountId: string,
  at: Date,
): Promise<RewardSnapshot> {
  const [[sums], daily] = await Promise.all([
    handle
      .select({
        xp: sql<number>`coalesce(sum(case when ${learningRewardTransactions.unit} = 'xp' then ${learningRewardTransactions.amount} else 0 end), 0)::int`,
        points: sql<number>`coalesce(sum(case when ${learningRewardTransactions.unit} = 'points' then ${learningRewardTransactions.amount} else 0 end), 0)::int`,
      })
      .from(learningRewardTransactions)
      .where(eq(learningRewardTransactions.accountId, accountId)),
    readDailyRewardProgress(handle, accountId, at),
  ])
  return { xpTotal: sums?.xp ?? 0, pointsBalance: sums?.points ?? 0, daily }
}

/** Distinct words the account has fully completed in any Wordbook (ADR 0031 scope). */
export async function readLearnedWordCount(handle: Handle, accountId: string): Promise<number> {
  const [row] = await handle
    .select({ total: countDistinct(learningWordCompletions.wordId) })
    .from(learningWordCompletions)
    .where(eq(learningWordCompletions.accountId, accountId))
  return row?.total ?? 0
}

export async function readSessionXp(handle: Handle, sessionId: string): Promise<number> {
  const [row] = await handle
    .select({ total: sql<number>`coalesce(sum(${learningRewardTransactions.amount}), 0)::int` })
    .from(learningRewardTransactions)
    .innerJoin(learningEvents, eq(learningEvents.id, learningRewardTransactions.sourceId))
    .where(
      and(
        eq(learningRewardTransactions.sourceType, 'learningEvent'),
        eq(learningRewardTransactions.unit, 'xp'),
        eq(learningEvents.sessionId, sessionId),
      ),
    )
  return row?.total ?? 0
}

export async function readPracticeDays(
  handle: Handle,
  accountId: string,
  at: Date,
): Promise<PracticeDaySummary> {
  const practiceDate = sql<string>`date(${learningTrainingSessions.completedAt} at time zone ${getSystemTimeZone()})::text`
  const rows = await handle
    .select({ date: practiceDate })
    .from(learningTrainingSessions)
    .where(
      and(
        eq(learningTrainingSessions.accountId, accountId),
        eq(learningTrainingSessions.status, 'completed'),
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`)
  return summarizePracticeDates(
    rows.map((row) => row.date),
    at,
  )
}

export function summarizePracticeDates(dates: readonly string[], at: Date): PracticeDaySummary {
  const today = businessDate(at)
  const yesterday = new Date(`${today}T00:00:00.000Z`)
  yesterday.setUTCDate(yesterday.getUTCDate() - 1)
  const anchor = dates.includes(today) ? today : yesterday.toISOString().slice(0, 10)
  let currentStreak = 0
  let longestStreak = 0
  let running = 0
  let previous: string | null = null
  for (const date of dates) {
    const prior = new Date(`${date}T00:00:00.000Z`)
    prior.setUTCDate(prior.getUTCDate() - 1)
    running = previous === prior.toISOString().slice(0, 10) ? running + 1 : 1
    longestStreak = Math.max(longestStreak, running)
    if (date === anchor) currentStreak = running
    previous = date
  }
  return {
    currentStreak,
    longestStreak,
    totalDays: dates.length,
    lastCompletedDate: dates.at(-1) ?? null,
  }
}

/** Accepted answer/reveal history is authoritative, including events that earned zero XP. */
export async function hasHandledQuestion(
  handle: Handle,
  accountId: string,
  questionId: string,
): Promise<boolean> {
  const [event] = await handle
    .select({ id: learningEvents.id })
    .from(learningEvents)
    .where(
      and(
        eq(learningEvents.accountId, accountId),
        eq(learningEvents.questionId, questionId),
        inArray(learningEvents.type, ['answer', 'reveal']),
      ),
    )
    .limit(1)
  return event !== undefined
}

/** The current answer is inserted after settlement, preserving first-handled XP accounting. */
async function hasPerfectWordGroup(
  tx: DbTransaction,
  input: {
    accountId: string
    sessionId: string
    questionId: string
    questionCount: number
  },
): Promise<boolean> {
  const history = await tx
    .select({
      questionId: learningEvents.questionId,
      type: learningEvents.type,
      correct: learningEvents.correct,
    })
    .from(learningEvents)
    .where(
      and(
        eq(learningEvents.accountId, input.accountId),
        eq(learningEvents.sessionId, input.sessionId),
        ne(learningEvents.type, 'complete'),
      ),
    )
    .orderBy(asc(learningEvents.occurredAt), asc(learningEvents.createdAt), asc(learningEvents.id))
  const firstAnswers = new Map<string, boolean>()
  for (const event of [
    ...history,
    { questionId: input.questionId, type: 'answer', correct: true },
  ]) {
    if (event.type !== 'answer' || event.questionId === null) return false
    if (!firstAnswers.has(event.questionId))
      firstAnswers.set(event.questionId, event.correct === true)
  }
  return firstAnswers.size === input.questionCount && [...firstAnswers.values()].every(Boolean)
}

export async function settleAcceptedLearningEvent(
  tx: DbTransaction,
  input: {
    accountId: string
    sessionId: string
    eventId: string
    wordbookId: string
    wordId: string
    wordRevisionId: string
    firstWordbookCompleted: boolean
    questionId: string
    questionType: XpQuestionType
    eventType: 'answer' | 'reveal' | 'skip'
    correct: boolean | null
    purpose: 'practice' | 'review'
    newWordCompletionId: string | null
    activeCorrectCount: number
    questionCount: number
    completed: boolean
    occurredAt: Date
  },
): Promise<FixedRewardOutcome> {
  const fixed: FixedRewardOutcome = {
    eventXpGranted: 0,
    completionPointsGranted: 0,
    badgesGranted: [],
    goalReachedByEvent: false,
  }
  await lockBadgeConfiguration(tx, 'read')
  const catalog = await readBadgeCatalog(tx)
  const triggeredActions = new Map<BadgeDefinition['action'], number>()
  const rules = await activeRules(tx)
  if (input.eventType !== 'skip') {
    const before = await readDailyRewardProgress(tx, input.accountId, input.occurredAt)
    const claim = await tx
      .insert(learningDailyQuestionClaims)
      .values({
        accountId: input.accountId,
        questionId: input.questionId,
        activityDate: before.date,
        firstEventId: input.eventId,
      })
      .onConflictDoNothing()
      .returning({ firstEventId: learningDailyQuestionClaims.firstEventId })
    if (claim.length > 0) {
      const firstPractice = !(await hasHandledQuestion(tx, input.accountId, input.questionId))
      const remaining = firstPractice
        ? 0
        : Math.max(
            0,
            (rules.get('repeatPracticeDailyLimit')?.amount ?? 0) -
              (await readDailyRepeatXp(tx, input.accountId, input.occurredAt)),
          )
      const quote = quoteQuestionXp(
        await readXpRules(tx),
        input.questionType,
        firstPractice,
        remaining,
      )
      const base = quote.base
      const bonus = input.correct ? quote.correctBonus : 0
      fixed.eventXpGranted = base + bonus
      await addGrant(tx, {
        accountId: input.accountId,
        unit: 'xp',
        amount: base,
        reason: 'questionHandled',
        sourceType: 'learningEvent',
        sourceId: input.eventId,
        occurredAt: input.occurredAt,
      })
      await addGrant(tx, {
        accountId: input.accountId,
        unit: 'xp',
        amount: bonus,
        reason: 'correctAnswerBonus',
        sourceType: 'learningEvent',
        sourceId: input.eventId,
        occurredAt: input.occurredAt,
      })
      fixed.goalReachedByEvent =
        before.goalQuestionCount !== null &&
        before.handledQuestionCount < before.goalQuestionCount &&
        before.handledQuestionCount + 1 >= before.goalQuestionCount
    }
  }
  if (fixed.goalReachedByEvent) triggeredActions.set('dailyGoal', 1)
  if (
    fixed.goalReachedByEvent &&
    (await grantBadge(tx, input.accountId, 'firstDailyGoal', input.occurredAt))
  ) {
    fixed.badgesGranted.push('firstDailyGoal')
  }
  if (input.eventType === 'answer' && input.correct === true && input.purpose === 'review') {
    const [mistake] = await tx
      .select({ id: learningEvents.id })
      .from(learningEvents)
      .innerJoin(
        learningTrainingSessions,
        eq(learningTrainingSessions.id, learningEvents.sessionId),
      )
      .where(
        and(
          eq(learningEvents.accountId, input.accountId),
          ne(learningEvents.id, input.eventId),
          eq(learningEvents.questionId, input.questionId),
          eq(learningEvents.type, 'answer'),
          eq(learningEvents.correct, false),
          eq(learningTrainingSessions.wordbookId, input.wordbookId),
          eq(learningTrainingSessions.wordId, input.wordId),
          eq(learningTrainingSessions.wordRevisionId, input.wordRevisionId),
        ),
      )
      .limit(1)
    if (mistake) triggeredActions.set('correctedMistake', 1)
    if (
      mistake &&
      (await grantBadge(tx, input.accountId, 'firstCorrectedMistake', input.occurredAt))
    ) {
      fixed.badgesGranted.push('firstCorrectedMistake')
    }
  }
  if (input.completed) {
    if (input.newWordCompletionId) {
      const learnedWordCount = await readLearnedWordCount(tx, input.accountId)
      triggeredActions.set('wordCompletion', learnedWordCount)
      if (
        learnedWordCount >= 30 &&
        (await grantBadge(tx, input.accountId, 'thirtyWordsCompletion', input.occurredAt))
      ) {
        fixed.badgesGranted.push('thirtyWordsCompletion')
      }
      const base = rules.get('firstWordCompletion')?.amount ?? 0
      const bonusRule = rules.get('activeCorrectnessBonus')
      const bonus =
        bonusRule &&
        bonusRule.thresholdPercent !== null &&
        input.activeCorrectCount * 100 >= bonusRule.thresholdPercent * input.questionCount
          ? bonusRule.amount
          : 0
      fixed.completionPointsGranted = base + bonus
      await addGrant(tx, {
        accountId: input.accountId,
        unit: 'points',
        amount: base,
        reason: 'firstWordCompletion',
        sourceType: 'wordCompletion',
        sourceId: input.newWordCompletionId,
        occurredAt: input.occurredAt,
      })
      await addGrant(tx, {
        accountId: input.accountId,
        unit: 'points',
        amount: bonus,
        reason: 'activeCorrectnessBonus',
        sourceType: 'wordCompletion',
        sourceId: input.newWordCompletionId,
        occurredAt: input.occurredAt,
      })
      if (await grantBadge(tx, input.accountId, 'firstWordCompletion', input.occurredAt)) {
        fixed.badgesGranted.push('firstWordCompletion')
      }
    }
    if (
      input.purpose === 'practice' &&
      input.eventType === 'answer' &&
      input.correct === true &&
      catalog.some((definition) => definition.id === 'perfectWordGroup' && definition.enabled) &&
      (await hasPerfectWordGroup(tx, input)) &&
      (await grantBadge(tx, input.accountId, 'perfectWordGroup', input.occurredAt))
    ) {
      fixed.badgesGranted.push('perfectWordGroup')
    }
    if (
      input.purpose === 'review' &&
      (await grantBadge(tx, input.accountId, 'firstReviewSession', input.occurredAt))
    ) {
      fixed.badgesGranted.push('firstReviewSession')
    }
    if (
      input.purpose === 'review' &&
      catalog.some((definition) => !definition.builtin && definition.action === 'reviewCompleted')
    ) {
      const [rounds] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(learningTrainingSessions)
        .where(
          and(
            eq(learningTrainingSessions.accountId, input.accountId),
            eq(learningTrainingSessions.purpose, 'review'),
            eq(learningTrainingSessions.status, 'completed'),
          ),
        )
      triggeredActions.set('reviewCompleted', rounds?.total ?? 0)
    }
    const days = await readPracticeDays(tx, input.accountId, input.occurredAt)
    triggeredActions.set('practiceDay', days.totalDays)
    if (
      days.totalDays >= 7 &&
      (await grantBadge(tx, input.accountId, 'sevenPracticeDays', input.occurredAt))
    ) {
      fixed.badgesGranted.push('sevenPracticeDays')
    }
  }
  if (
    input.eventType !== 'skip' &&
    catalog.some((definition) => definition.id === 'maxAccountLevel' && definition.enabled)
  ) {
    const progression = await readBuddyProgression(tx)
    if ((progression.levels.at(-1)?.level ?? 1) >= 2) {
      const { xpTotal } = await readRewardSnapshot(tx, input.accountId, input.occurredAt)
      if (
        projectAccountLevel(progression, xpTotal).nextLevelXp === null &&
        (await grantBadge(tx, input.accountId, 'maxAccountLevel', input.occurredAt))
      ) {
        fixed.badgesGranted.push('maxAccountLevel')
      }
    }
  }
  if (
    input.firstWordbookCompleted &&
    (await grantBadge(tx, input.accountId, 'firstWordbookCompletion', input.occurredAt))
  ) {
    fixed.badgesGranted.push('firstWordbookCompletion')
  }
  if (
    input.firstWordbookCompleted &&
    catalog.some((definition) => !definition.builtin && definition.action === 'wordbookCompletion')
  ) {
    const [books] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(learningBadgeWordbookCompletions)
      .where(eq(learningBadgeWordbookCompletions.accountId, input.accountId))
    triggeredActions.set('wordbookCompletion', books?.total ?? 0)
  }
  for (const definition of catalog) {
    if (definition.builtin || !definition.enabled) continue
    const count = triggeredActions.get(definition.action)
    if (count === undefined || count < definition.threshold) continue
    if (await grantBadge(tx, input.accountId, definition.id, input.occurredAt)) {
      fixed.badgesGranted.push(definition.id)
    }
  }
  const order = new Map(catalog.map((definition, index) => [definition.id, index]))
  fixed.badgesGranted.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0))
  return fixed
}

export async function readBadges(handle: Handle, accountId: string) {
  return handle
    .select({ badgeId: learningRewardBadges.badgeId, grantedAt: learningRewardBadges.grantedAt })
    .from(learningRewardBadges)
    .where(eq(learningRewardBadges.accountId, accountId))
    .orderBy(asc(learningRewardBadges.grantedAt), asc(learningRewardBadges.badgeId))
}

export async function readRewardTransactions(handle: Handle, accountId: string) {
  return handle
    .select()
    .from(learningRewardTransactions)
    .where(eq(learningRewardTransactions.accountId, accountId))
    .orderBy(desc(learningRewardTransactions.occurredAt), desc(learningRewardTransactions.id))
}
