import { z } from 'zod'
import {
  isoDateSchema,
  isoDateTimeSchema,
  opaqueIdSchema,
  withRequestId,
} from '@/modules/client-api/contracts/common'
import { ianaTimeZoneSchema } from '@/modules/client-api/contracts/timezone'
import { badgeIdSchema } from '@/modules/learning-rewards/badge-definition'
import { goalPlanSchema } from './goal-plans'

const nonnegative = z.number().int().nonnegative()
export const dailyRewardV1Schema = z.strictObject({
  date: isoDateSchema,
  timezone: ianaTimeZoneSchema,
  goalQuestionCount: z.number().int().min(1).max(100).nullable(),
  handledQuestionCount: nonnegative,
  goalReached: z.boolean(),
})
export const rewardBadgeIdSchema = badgeIdSchema
export const badgeAssetV1Schema = z.strictObject({
  badgeId: rewardBadgeIdSchema,
  name: z.string().trim().min(1).max(20),
  description: z.string().trim().min(1).max(100),
  material: z.enum(['silver', 'gold']),
  version: z.string().regex(/^[a-f0-9]{16}$/u),
  colorUrl: z.url(),
  grayscaleUrl: z.url(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  format: z.literal('image/png'),
})
export const accountLevelV1Schema = z.strictObject({
  level: z.number().int().min(1).max(30),
  levelStartXp: nonnegative,
  nextLevelXp: nonnegative.nullable(),
})
export const sessionLevelUpV1Schema = z
  .strictObject({
    from: z.number().int().min(1).max(30),
    to: z.number().int().min(1).max(30),
  })
  .nullable()
export const trainingRewardV1Schema = z.strictObject({
  goalPlan: goalPlanSchema.optional(),
  goalPlanAchievedByEvent: z.boolean().optional(),
  eventXpGranted: nonnegative,
  sessionXpGranted: nonnegative,
  level: accountLevelV1Schema,
  sessionLevelUp: sessionLevelUpV1Schema,
  completionPointsGranted: nonnegative,
  xpTotal: nonnegative,
  pointsBalance: nonnegative,
  badgesGranted: z.array(rewardBadgeIdSchema),
  goalReachedByEvent: z.boolean(),
  daily: dailyRewardV1Schema,
})
export const rewardsResponseV1Schema = withRequestId({
  goalPlan: goalPlanSchema.optional(),
  level: accountLevelV1Schema,
  xpTotal: nonnegative,
  pointsBalance: nonnegative,
  daily: dailyRewardV1Schema,
  practiceDays: z.strictObject({
    currentStreak: nonnegative,
    longestStreak: nonnegative,
    totalDays: nonnegative,
    lastCompletedDate: isoDateSchema.nullable(),
  }),
  badges: z.array(z.strictObject({ badgeId: rewardBadgeIdSchema, grantedAt: isoDateTimeSchema })),
  badgeAssets: z.array(badgeAssetV1Schema),
  learnedWordCount: nonnegative,
})
export const todayResponseV1Schema = withRequestId({
  goalPlan: goalPlanSchema.optional(),
  date: isoDateSchema,
  timezone: ianaTimeZoneSchema,
  handledQuestionCount: nonnegative,
  xpGranted: nonnegative,
  pointsGranted: nonnegative,
  wordbooks: z.array(
    z.strictObject({
      wordbookId: opaqueIdSchema,
      name: z.string().trim().min(1),
      handledQuestionCount: nonnegative,
      completedWordCount: nonnegative,
      xpGranted: nonnegative,
      pointsGranted: nonnegative,
      lastActivityAt: isoDateTimeSchema,
    }),
  ),
})
export const setDailyGoalBodySchema = z.strictObject({
  goalQuestionCount: z.number().int().min(1).max(100).nullable(),
})
export const dailyGoalResponseV1Schema = withRequestId({ daily: dailyRewardV1Schema })
export const rewardTransactionsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().trim().min(1).optional(),
})
export const rewardTransactionsResponseV1Schema = withRequestId({
  items: z.array(
    z.strictObject({
      transactionId: opaqueIdSchema,
      unit: z.enum(['xp', 'points']),
      amount: z.number().int(),
      reason: z.enum([
        'questionHandled',
        'correctAnswerBonus',
        'firstWordCompletion',
        'activeCorrectnessBonus',
        'appearanceRedemption',
        'buddyRedemption',
      ]),
      source: z.strictObject({
        type: z.enum(['learningEvent', 'wordCompletion', 'pointRedemption']),
        id: opaqueIdSchema,
      }),
      occurredAt: isoDateTimeSchema,
    }),
  ),
  nextCursor: z.string().nullable(),
})
