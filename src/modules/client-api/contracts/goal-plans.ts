import { z } from 'zod'
import { goalTargetsSchema } from '@/modules/learning-rewards/goal-plan-definition'
import { practiceClockSchema } from '@/modules/learning-rewards/practice-clock-definition'
import { isoDateSchema, isoDateTimeSchema, withRequestId } from './common'
import { ianaTimeZoneSchema } from './timezone'
export const goalAchievementSchema = z
  .strictObject({ at: isoDateTimeSchema, reason: z.enum(['practice', 'adjustment', 'reenabled']) })
  .nullable()
const progressSchema = z.strictObject({
  questions: z.number().int().nonnegative(),
  seconds: z.number().int().nonnegative(),
  words: z.number().int().nonnegative(),
})
export const goalDaySchema = z.strictObject({
  date: isoDateSchema,
  mode: z.enum(['legacy', 'threePart']),
  targets: goalTargetsSchema.nullable(),
  enabled: z.boolean(),
  progress: progressSchema,
  achievement: goalAchievementSchema,
})
export const goalPlanSchema = goalDaySchema.extend({
  onboarding: z.enum(['required', 'exempt', 'completed']),
  legacyQuestionCount: z.number().int().min(1).max(100).nullable(),
  timezone: ianaTimeZoneSchema,
  satisfied: z.boolean(),
})
export const goalPlanReadResponseSchema = withRequestId({
  goalPlan: goalPlanSchema,
  history: z.array(goalDaySchema).length(7),
})
export const goalPlanMutationResponseSchema = withRequestId({
  goalPlan: goalPlanSchema,
  replayed: z.boolean(),
  achievedByRequest: z.boolean(),
})
export const practiceHeartbeatResponseSchema = withRequestId({
  ...goalPlanMutationResponseSchema.shape,
  clock: practiceClockSchema,
})
