import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import { learningEvents } from '@/db/schema/learning-facts'
import { learningDailyQuestionClaims } from '@/db/schema/learning-rewards'
import { businessDate } from '@/lib/business-calendar'
import type { FrozenTrainingSession } from '@/modules/learning-facts/contracts'
import { readDailyRepeatXp } from '@/modules/learning-rewards/repeat-xp'
import { xpQuestionType } from '@/modules/learning-rewards/rule-registry'
import { quoteQuestionXp, readXpRules } from '@/modules/learning-rewards/xp-rules'

export type QuestionXpPreview = { base: number; correctBonus: number; claimedToday: boolean }
export type SessionXpPreviews = ReadonlyMap<string, QuestionXpPreview>

/** Receives a session already authorized by Learning Facts; performs no writes or reservations. */
export async function readSessionXpPreviews(
  session: FrozenTrainingSession,
  at = new Date(),
): Promise<SessionXpPreviews> {
  const ids = session.questions.map((question) => question.questionId)
  if (ids.length === 0) return new Map()
  return db.transaction(async (tx) => {
    // Match the settlement account lock so facts and remaining allowance form one view.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`learning-reward:${session.accountId}`}, 0))`,
    )
    const rules = await readXpRules(tx)
    const [handled, claimed, spent] = await Promise.all([
      tx
        .selectDistinct({ questionId: learningEvents.questionId })
        .from(learningEvents)
        .where(
          and(
            eq(learningEvents.accountId, session.accountId),
            inArray(learningEvents.questionId, ids),
            inArray(learningEvents.type, ['answer', 'reveal']),
          ),
        ),
      tx
        .select({ questionId: learningDailyQuestionClaims.questionId })
        .from(learningDailyQuestionClaims)
        .where(
          and(
            eq(learningDailyQuestionClaims.accountId, session.accountId),
            eq(learningDailyQuestionClaims.activityDate, businessDate(at)),
            inArray(learningDailyQuestionClaims.questionId, ids),
          ),
        ),
      readDailyRepeatXp(tx, session.accountId, at),
    ])
    const handledIds = new Set(handled.map((entry) => entry.questionId))
    const claimedIds = new Set(claimed.map((entry) => entry.questionId))
    const remaining = Math.max(0, (rules.get('repeatPracticeDailyLimit') ?? 0) - spent)
    const byId = new Map(
      session.contentSnapshot.questions.map((question) => [question.questionId, question]),
    )
    return new Map(
      ids.map((id) => {
        const question = byId.get(id)
        if (!question) throw new TypeError('Training Session references a missing frozen question')
        const claimedToday = claimedIds.has(id)
        const quote = claimedToday
          ? { base: 0, correctBonus: 0 }
          : quoteQuestionXp(rules, xpQuestionType(question.type), !handledIds.has(id), remaining)
        return [id, { ...quote, claimedToday }]
      }),
    )
  })
}
