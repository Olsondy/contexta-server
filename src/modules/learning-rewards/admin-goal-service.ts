import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learningGoalConfiguration, learningGoalPresets } from '@/db/schema/learning-goal-plans'
import { appendAuditLog } from '@/modules/audit/service'
import type { RewardRuleActor } from './admin-rule-service'
import { RewardRuleError } from './admin-rule-service'
import { goalMappingSchema, goalPresetSchema } from './goal-plan-definition'
import { goalConfiguration } from './goal-plan-repository'

function authorize(actor: RewardRuleActor) {
  if (actor.role !== 'admin')
    throw new RewardRuleError('当前角色无权管理每日目标', 'INSUFFICIENT_PERMISSION')
}
const deleteSchema = z.strictObject({
  id: z.uuid(),
  replacementId: z.uuid().optional(),
  revision: z.number().int().positive(),
})
const saveSchema = goalPresetSchema.extend({ revision: z.number().int().positive() })
const mappingSchema = z.strictObject({
  mapping: goalMappingSchema,
  revision: z.number().int().positive(),
})
function parse<T>(schema: z.ZodType<T>, raw: unknown) {
  const p = schema.safeParse(raw)
  if (!p.success)
    throw new RewardRuleError(
      '请检查输入内容',
      'INVALID_INPUT',
      p.error.flatten().fieldErrors as Record<string, string[]>,
    )
  return p.data
}
export async function listGoalConfiguration(actor: RewardRuleActor) {
  authorize(actor)
  return db.transaction(async (tx) => {
    const config = await goalConfiguration(tx)
    return {
      ...config,
      presets: await tx
        .select()
        .from(learningGoalPresets)
        .orderBy(learningGoalPresets.minutes, learningGoalPresets.id),
    }
  })
}
export type GoalConfiguration = Awaited<ReturnType<typeof listGoalConfiguration>>
export async function mutateGoalConfiguration(
  actor: RewardRuleActor,
  operation: 'save' | 'delete' | 'mapping',
  raw: unknown,
) {
  authorize(actor)
  return db.transaction(async (tx) => {
    const config = await goalConfiguration(tx)
    const input =
      operation === 'save'
        ? parse(saveSchema, raw)
        : operation === 'delete'
          ? parse(deleteSchema, raw)
          : parse(mappingSchema, raw)
    if (input.revision !== config.revision)
      throw new RewardRuleError('配置已被更新，请刷新页面后重试', 'INVALID_INPUT')
    let mapping = config.mapping,
      targetId: string | undefined
    if ('mapping' in input) {
      const presets = await tx.select().from(learningGoalPresets),
        ids = new Set(presets.map((p) => p.id))
      if (input.mapping.some((id) => !ids.has(id)))
        throw new RewardRuleError('请选择存在的目标套组', 'INVALID_INPUT')
      mapping = input.mapping
    } else if ('name' in input) {
      const { revision: _revision, id, ...values } = input
      targetId = id ?? randomUUID()
      if (id) {
        const updated = await tx
          .update(learningGoalPresets)
          .set(values)
          .where(eq(learningGoalPresets.id, id))
          .returning()
        if (!updated.length) throw new RewardRuleError('套组不存在，请刷新后重试', 'INVALID_INPUT')
      } else await tx.insert(learningGoalPresets).values({ id: targetId, ...values })
    } else {
      targetId = input.id
      if (mapping.includes(input.id)) {
        if (!input.replacementId || input.replacementId === input.id)
          throw new RewardRuleError('请选择另一个套组替换答案映射', 'INVALID_INPUT', {
            replacementId: ['请选择替代套组'],
          })
        const [replacement] = await tx
          .select()
          .from(learningGoalPresets)
          .where(eq(learningGoalPresets.id, input.replacementId))
        if (!replacement) throw new RewardRuleError('替代套组不存在', 'INVALID_INPUT')
        mapping = mapping.map((id) => (id === input.id ? replacement.id : id))
      }
      const removed = await tx
        .delete(learningGoalPresets)
        .where(eq(learningGoalPresets.id, input.id))
        .returning()
      if (!removed.length) throw new RewardRuleError('套组不存在，请刷新后重试', 'INVALID_INPUT')
    }
    await tx
      .update(learningGoalConfiguration)
      .set({ mapping, revision: config.revision + 1 })
      .where(eq(learningGoalConfiguration.id, 1))
    await appendAuditLog(
      actor,
      {
        action: `goalConfiguration.${operation}`,
        targetType: 'goalPreset',
        targetId,
        metadata: { ...input, revision: config.revision + 1 },
      },
      tx,
    )
  })
}
