import { sql } from 'drizzle-orm'
import type { db } from '@/db/client'
import { learningRewardRules } from '@/db/schema/learning-rewards'
import { learningXpRuleOverrides } from '@/db/schema/learning-xp-overrides'
import type { DbTransaction } from '@/modules/audit/service'
import type { XpQuestionType, XpRuleCode } from '@/modules/learning-rewards/rule-registry'

export type XpRules = ReadonlyMap<string, number>

/** Read default and override values in one statement; disabled overrides explicitly grant zero. */
export async function readXpRules(handle: DbTransaction | typeof db): Promise<XpRules> {
  const rows = await handle
    .select({
      key: learningRewardRules.eventCode,
      amount: learningRewardRules.amount,
      enabled: learningRewardRules.enabled,
    })
    .from(learningRewardRules)
    .unionAll(
      handle
        .select({
          key: sql<string>`${learningXpRuleOverrides.eventCode} || ':' || ${learningXpRuleOverrides.questionType}`,
          amount: learningXpRuleOverrides.amount,
          enabled: learningXpRuleOverrides.enabled,
        })
        .from(learningXpRuleOverrides),
    )
  return new Map(rows.map((row) => [row.key, row.enabled ? row.amount : 0]))
}

export function xpRuleAmount(rules: XpRules, code: XpRuleCode, type: XpQuestionType): number {
  return rules.get(`${code}:${type}`) ?? rules.get(code) ?? 0
}

export function quoteQuestionXp(
  rules: XpRules,
  type: XpQuestionType,
  firstPractice: boolean,
  repeatRemaining = Number.POSITIVE_INFINITY,
) {
  const configured = xpRuleAmount(
    rules,
    firstPractice ? 'questionHandledFirst' : 'questionHandledRepeat',
    type,
  )
  return {
    base: firstPractice ? configured : Math.min(configured, Math.max(0, repeatRemaining)),
    correctBonus: firstPractice ? xpRuleAmount(rules, 'correctAnswerBonus', type) : 0,
  }
}
