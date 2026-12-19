import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learningDailyGoalHistory } from '@/db/schema/learning-daily-goal-history'
import {
  learningGoalPlanHistory,
  learningGoalPlans,
  learningGoalPresets,
} from '@/db/schema/learning-goal-plans'
import { learningDailyGoals } from '@/db/schema/learning-rewards'
import { sevenBusinessDates } from '@/lib/business-calendar'
import type { DbTransaction } from '@/modules/audit/service'
import type { LearnerIdentityService } from '@/modules/learner-identity/contracts'
import { LearningFactsError } from '@/modules/learning-facts/domain'
import { lockRewardAccount } from './buddy-form-repository'
import {
  type GoalTargets,
  submitGoalAnswersSchema,
  updateGoalPlanSchema,
} from './goal-plan-definition'
import {
  goalConfiguration,
  readGoalHistory,
  readGoalPlan,
  recordGoalAchievement,
  requireGoalAccount,
} from './goal-plan-repository'
import { mutateReward } from './reward-mutations'

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new LearningFactsError('请求内容无效', 'INVALID_INPUT')
  return parsed.data
}
async function saveTargets(
  tx: DbTransaction,
  accountId: string,
  targets: GoalTargets,
  enabled: boolean,
  at: Date,
) {
  await tx.insert(learningGoalPlanHistory).values({ accountId, targets, enabled, changedAt: at })
  // Keep the established question-based reward/medal projection separate from overall achievement.
  await tx
    .insert(learningDailyGoalHistory)
    .values({ accountId, questionCount: enabled ? targets.questions : null, changedAt: at })
  if (enabled)
    await tx
      .insert(learningDailyGoals)
      .values({ accountId, questionCount: targets.questions, updatedAt: at })
      .onConflictDoUpdate({
        target: learningDailyGoals.accountId,
        set: { questionCount: targets.questions, updatedAt: at },
      })
  else await tx.delete(learningDailyGoals).where(eq(learningDailyGoals.accountId, accountId))
}
export function createGoalPlanService(input: {
  learnerIdentity: Pick<LearnerIdentityService, 'requireCapability'>
  now?: () => Date
}) {
  const now = input.now ?? (() => new Date())
  async function account(raw: unknown) {
    const id = parse(z.uuid(), raw)
    await input.learnerIdentity.requireCapability(id, 'ordinaryAccess')
    return id
  }
  async function command<T>(
    id: string,
    key: unknown,
    name: string,
    payload: T,
    run: (tx: DbTransaction, at: Date) => Promise<boolean>,
  ) {
    return mutateReward({
      accountId: id,
      key: parse(z.string().min(8).max(160), key),
      command: name,
      payload,
      now: now(),
      run: async (tx, replay) => {
        await requireGoalAccount(tx, id)
        const at = now()
        const achievedByRequest = replay ? false : await run(tx, at)
        return { goalPlan: await readGoalPlan(tx, id, at), replayed: replay, achievedByRequest }
      },
    })
  }
  return {
    async getGoalPlan(raw: unknown) {
      const id = await account(raw)
      return db.transaction(async (tx) => {
        await lockRewardAccount(tx, id)
        await requireGoalAccount(tx, id)
        const at = now()
        return {
          goalPlan: await readGoalPlan(tx, id, at),
          history: await readGoalHistory(tx, id, sevenBusinessDates(at), at),
        }
      })
    },
    async submitGoalAnswers(raw: unknown, body: unknown, key: unknown) {
      const id = await account(raw),
        value = parse(submitGoalAnswersSchema, body)
      return command(id, key, 'submitGoalAnswers', value, async (tx, at) => {
        const [old] = await tx
          .select()
          .from(learningGoalPlans)
          .where(eq(learningGoalPlans.accountId, id))
        if (old && value.intent === 'initial') return false
        const configuration = await goalConfiguration(tx)
        const presetId =
          configuration.mapping[
            'ABCD'.indexOf(value.schedule) * 4 + 'ABCD'.indexOf(value.intensity)
          ]
        if (!presetId) throw new LearningFactsError('目标配置暂不可用', 'CONTENT_UNAVAILABLE')
        const [preset] = await tx
          .select()
          .from(learningGoalPresets)
          .where(eq(learningGoalPresets.id, presetId))
        if (!preset) throw new LearningFactsError('目标配置暂不可用', 'CONTENT_UNAVAILABLE')
        const targets = {
          minutes: preset.minutes,
          questions: preset.questions,
          words: preset.words,
        }
        const values = {
          targets,
          enabled: true,
          answers: { schedule: value.schedule, intensity: value.intensity },
          completedAt: old?.completedAt ?? at,
        }
        await tx
          .insert(learningGoalPlans)
          .values({ accountId: id, ...values })
          .onConflictDoUpdate({ target: learningGoalPlans.accountId, set: values })
        await saveTargets(tx, id, targets, true, at)
        await recordGoalAchievement(tx, id, at, 'adjustment')
        return false
      })
    },
    async updateGoalPlan(raw: unknown, body: unknown, key: unknown) {
      const id = await account(raw),
        value = parse(updateGoalPlanSchema, body)
      return command(id, key, 'updateGoalPlan', value, async (tx, at) => {
        const [old] = await tx
          .select()
          .from(learningGoalPlans)
          .where(eq(learningGoalPlans.accountId, id))
        if (!old) throw new LearningFactsError('请先完成目标问答', 'INVALID_INPUT')
        await tx.update(learningGoalPlans).set(value).where(eq(learningGoalPlans.accountId, id))
        await saveTargets(tx, id, value.targets, value.enabled, at)
        await recordGoalAchievement(
          tx,
          id,
          at,
          !old.enabled && value.enabled ? 'reenabled' : 'adjustment',
        )
        return false
      })
    },
  }
}
