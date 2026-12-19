import { z } from 'zod'

export const goalTargetsSchema = z.strictObject({
  minutes: z.number().int().min(1).max(1440),
  questions: z.number().int().min(1).max(100),
  words: z.number().int().min(1).max(1000),
})
export type GoalTargets = z.infer<typeof goalTargetsSchema>
export const goalAnswersSchema = z.strictObject({
  schedule: z.enum(['A', 'B', 'C', 'D']),
  intensity: z.enum(['A', 'B', 'C', 'D']),
})
export const submitGoalAnswersSchema = goalAnswersSchema.extend({
  intent: z.enum(['initial', 'replace']).default('initial'),
})
export const updateGoalPlanSchema = z.strictObject({
  targets: goalTargetsSchema,
  enabled: z.boolean(),
})
export const goalPresetSchema = goalTargetsSchema.extend({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(40),
})
export const goalMappingSchema = z.array(z.uuid()).length(16)
export const goalSchedules = [
  '忙里抽空，分几次练',
  '每天留一小段固定时间',
  '每天安排一段专门的学习时间',
  '时间比较充裕，可以分多轮练',
]
export const goalIntensities = [
  '少一点，先养成习惯',
  '适量练习，稳定积累',
  '多练一些，认真巩固',
  '投入更多，集中提升',
]
export const defaultGoalPresets = [
  {
    id: '71000000-0000-4000-8000-000000000001',
    name: '轻量起步',
    minutes: 15,
    questions: 12,
    words: 3,
  },
  {
    id: '71000000-0000-4000-8000-000000000002',
    name: '日常积累',
    minutes: 25,
    questions: 18,
    words: 5,
  },
  {
    id: '71000000-0000-4000-8000-000000000003',
    name: '专注练习',
    minutes: 60,
    questions: 35,
    words: 8,
  },
  {
    id: '71000000-0000-4000-8000-000000000004',
    name: '深入学习',
    minutes: 120,
    questions: 55,
    words: 12,
  },
]
export const defaultGoalMapping = [1, 1, 2, 2, 1, 2, 2, 3, 1, 2, 3, 4, 2, 3, 4, 4].map((i) => {
  const preset = defaultGoalPresets[i - 1]
  if (!preset) throw new Error('Missing default goal preset')
  return preset.id
})

/** Count the union, not the sum, preserving millisecond precision until the final projection. */
export function intervalSeconds(
  intervals: { startedAt: Date; endedAt: Date }[],
  start: Date,
  end: Date,
) {
  const sorted = intervals
    .map((i) => [Math.max(+i.startedAt, +start), Math.min(+i.endedAt, +end)] as const)
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0])
  let total = 0,
    right = +start
  for (const [a, b] of sorted) {
    total += Math.max(0, b - Math.max(a, right))
    right = Math.max(right, b)
  }
  return Math.floor(total / 1000)
}
