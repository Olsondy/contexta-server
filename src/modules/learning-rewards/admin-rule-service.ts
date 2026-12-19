import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learningRewardRules } from '@/db/schema/learning-rewards'
import { learningXpRuleOverrides } from '@/db/schema/learning-xp-overrides'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import {
  type RewardRuleCode,
  rewardRuleDefinitions,
  xpQuestionTypeLabels,
  xpQuestionTypes,
  xpRuleCodes,
} from '@/modules/learning-rewards/rule-registry'

export type RewardRuleActor = { adminUserId: string; role: AdminRole; requestId?: string }

export class RewardRuleError extends Error {
  constructor(
    message: string,
    readonly code: 'INSUFFICIENT_PERMISSION' | 'INVALID_INPUT',
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message)
  }
}

const codeSchema = z.enum(rewardRuleDefinitions.map((rule) => rule.code))
const ruleSchema = z.strictObject({
  eventCode: codeSchema,
  questionType: z.enum(xpQuestionTypes).nullable().default(null),
  amount: z.number().int().min(0).max(1_000_000),
  thresholdPercent: z.number().int().min(0).max(100).nullable(),
  enabled: z.boolean(),
})

const xpRowSchema = z
  .strictObject({
    questionType: z.enum(xpQuestionTypes).nullable(),
    rules: z
      .array(
        z.strictObject({
          eventCode: z.enum(xpRuleCodes),
          mode: z.enum(['inherit', 'custom', 'disabled']),
          amount: z
            .number({ error: '请输入奖励数值' })
            .int('请输入整数')
            .min(0, '请输入 0–1000000 的整数')
            .max(1_000_000, '请输入 0–1000000 的整数')
            .nullable(),
        }),
      )
      .length(xpRuleCodes.length),
  })
  .superRefine((input, context) => {
    const seen = new Set<string>()
    input.rules.forEach((rule, index) => {
      if (seen.has(rule.eventCode)) {
        context.addIssue({
          code: 'custom',
          path: ['rules', index, 'eventCode'],
          message: '规则不能重复',
        })
      }
      seen.add(rule.eventCode)
      if (rule.mode === 'inherit' && input.questionType === null) {
        context.addIssue({
          code: 'custom',
          path: ['rules', index, 'mode'],
          message: '全局规则不能沿用自身',
        })
      }
      if (rule.mode !== 'inherit' && rule.amount === null) {
        context.addIssue({
          code: 'custom',
          path: ['rules', index, 'amount'],
          message: '请输入奖励数值',
        })
      }
    })
  })

function assertAdmin(actor: RewardRuleActor, permission: 'read' | 'write') {
  if (!hasAdminPermission(actor.role, { rewardRule: [permission] })) {
    throw new RewardRuleError('当前角色无权管理奖励规则', 'INSUFFICIENT_PERMISSION')
  }
}

function parseCode(raw: unknown): RewardRuleCode {
  const parsed = codeSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RewardRuleError('奖励事件无效', 'INVALID_INPUT', {
      eventCode: ['请选择已注册的奖励事件'],
    })
  }
  return parsed.data
}

export async function listRewardRules(actor: RewardRuleActor) {
  assertAdmin(actor, 'read')
  const rows = await db.select().from(learningRewardRules)
  const byCode = new Map(rows.map((row) => [row.eventCode, row]))
  const defaults = rewardRuleDefinitions.map((definition) => {
    const row = byCode.get(definition.code)
    return {
      ...definition,
      questionType: null as (typeof xpQuestionTypes)[number] | null,
      configured: Boolean(row),
      amount: row?.amount ?? null,
      thresholdPercent: row?.thresholdPercent ?? null,
      enabled: row?.enabled ?? false,
      updatedAt: row?.updatedAt ?? null,
    }
  })
  const overrides = await db.select().from(learningXpRuleOverrides)
  return [
    ...defaults,
    ...xpQuestionTypes.flatMap((questionType) =>
      rewardRuleDefinitions
        .filter((definition) => (xpRuleCodes as readonly string[]).includes(definition.code))
        .map((definition) => {
          const row = overrides.find(
            (item) => item.eventCode === definition.code && item.questionType === questionType,
          )
          return {
            ...definition,
            label: `${xpQuestionTypeLabels[questionType]} · ${definition.label}`,
            questionType,
            configured: Boolean(row),
            amount: row?.amount ?? null,
            thresholdPercent: null,
            enabled: row?.enabled ?? false,
            updatedAt: row?.updatedAt ?? null,
          }
        }),
    ),
  ]
}

export async function saveRewardRule(raw: unknown, actor: RewardRuleActor) {
  assertAdmin(actor, 'write')
  const parsed = ruleSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RewardRuleError('请检查奖励规则', 'INVALID_INPUT', parsed.error.flatten().fieldErrors)
  }
  const input = parsed.data
  if (input.questionType && !(xpRuleCodes as readonly string[]).includes(input.eventCode)) {
    throw new RewardRuleError('此规则不能按题型设置', 'INVALID_INPUT', {
      questionType: ['请选择 XP 规则'],
    })
  }
  const definition = rewardRuleDefinitions.find((rule) => rule.code === input.eventCode)
  if (
    (definition?.hasThreshold && input.thresholdPercent === null) ||
    (!definition?.hasThreshold && input.thresholdPercent !== null)
  ) {
    throw new RewardRuleError('请检查达标阈值', 'INVALID_INPUT', {
      thresholdPercent: [definition?.hasThreshold ? '请输入 0–100 的阈值' : '此事件没有阈值'],
    })
  }
  await db.transaction((tx) => writeRewardRule(input, actor, tx))
}

/** Validate the complete row before atomically saving its values and audit records. */
export async function saveXpRuleRow(raw: unknown, actor: RewardRuleActor) {
  assertAdmin(actor, 'write')
  const parsed = xpRowSchema.safeParse(raw)
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.')
      fieldErrors[key] ??= []
      fieldErrors[key].push(issue.message)
    }
    throw new RewardRuleError('请检查题型 XP 配置', 'INVALID_INPUT', fieldErrors)
  }
  const { questionType, rules } = parsed.data
  await db.transaction(async (tx) => {
    for (const rule of rules) {
      if (rule.mode === 'inherit') {
        await removeRewardRule(rule.eventCode, questionType, actor, tx)
      } else {
        await writeRewardRule(
          {
            eventCode: rule.eventCode,
            questionType,
            amount: rule.amount ?? 0,
            thresholdPercent: null,
            enabled: rule.mode === 'custom',
          },
          actor,
          tx,
          // Disabling a never-configured global rule changes nothing; keep it unconfigured.
          { createDisabled: questionType !== null },
        )
      }
    }
  })
}

async function writeRewardRule(
  input: z.infer<typeof ruleSchema>,
  actor: RewardRuleActor,
  tx: DbTransaction,
  { createDisabled = true }: { createDisabled?: boolean } = {},
) {
  if (input.questionType) {
    const questionType = input.questionType
    const [before] = await tx
      .select()
      .from(learningXpRuleOverrides)
      .where(
        and(
          eq(learningXpRuleOverrides.eventCode, input.eventCode),
          eq(learningXpRuleOverrides.questionType, questionType),
        ),
      )
    if (before && before.amount === input.amount && before.enabled === input.enabled) return
    if (!before && !input.enabled && !createDisabled) return
    const value = {
      eventCode: input.eventCode,
      questionType,
      amount: input.amount,
      enabled: input.enabled,
      updatedAt: new Date(),
    }
    await tx
      .insert(learningXpRuleOverrides)
      .values(value)
      .onConflictDoUpdate({
        target: [learningXpRuleOverrides.eventCode, learningXpRuleOverrides.questionType],
        set: value,
      })
    await appendAuditLog(
      actor,
      {
        action: before ? 'reward_rule.updated' : 'reward_rule.created',
        targetType: 'reward_rule',
        targetId: `${input.eventCode}:${questionType}`,
        metadata: {
          before: before ? { amount: before.amount, enabled: before.enabled } : null,
          after: { amount: input.amount, enabled: input.enabled },
          questionType,
        },
      },
      tx,
    )
    return
  }
  const [before] = await tx
    .select()
    .from(learningRewardRules)
    .where(eq(learningRewardRules.eventCode, input.eventCode))
    .limit(1)
  if (
    before &&
    before.amount === input.amount &&
    before.thresholdPercent === input.thresholdPercent &&
    before.enabled === input.enabled
  )
    return
  if (!before && !input.enabled && !createDisabled) return
  await tx
    .insert(learningRewardRules)
    .values({
      eventCode: input.eventCode,
      amount: input.amount,
      thresholdPercent: input.thresholdPercent,
      enabled: input.enabled,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: learningRewardRules.eventCode,
      set: {
        amount: input.amount,
        thresholdPercent: input.thresholdPercent,
        enabled: input.enabled,
        updatedAt: new Date(),
      },
    })
  await appendAuditLog(
    actor,
    {
      action: before ? 'reward_rule.updated' : 'reward_rule.created',
      targetType: 'reward_rule',
      targetId: input.eventCode,
      metadata: {
        before: before
          ? {
              amount: before.amount,
              thresholdPercent: before.thresholdPercent,
              enabled: before.enabled,
            }
          : null,
        after: {
          amount: input.amount,
          thresholdPercent: input.thresholdPercent,
          enabled: input.enabled,
        },
      },
    },
    tx,
  )
}

export async function deleteRewardRule(
  rawCode: unknown,
  actor: RewardRuleActor,
  rawQuestionType: unknown = null,
) {
  assertAdmin(actor, 'write')
  const eventCode = parseCode(rawCode)
  if (rawQuestionType !== null) {
    const parsedType = z.enum(xpQuestionTypes).safeParse(rawQuestionType)
    if (!parsedType.success || !(xpRuleCodes as readonly string[]).includes(eventCode)) {
      throw new RewardRuleError('题型奖励规则无效', 'INVALID_INPUT')
    }
    await db.transaction((tx) => removeRewardRule(eventCode, parsedType.data, actor, tx))
    return
  }
  await db.transaction((tx) => removeRewardRule(eventCode, null, actor, tx))
}

async function removeRewardRule(
  eventCode: RewardRuleCode,
  questionType: (typeof xpQuestionTypes)[number] | null,
  actor: RewardRuleActor,
  tx: DbTransaction,
) {
  if (questionType) {
    const [before] = await tx
      .delete(learningXpRuleOverrides)
      .where(
        and(
          eq(learningXpRuleOverrides.eventCode, eventCode),
          eq(learningXpRuleOverrides.questionType, questionType),
        ),
      )
      .returning()
    if (before)
      await appendAuditLog(
        actor,
        {
          action: 'reward_rule.deleted',
          targetType: 'reward_rule',
          targetId: `${eventCode}:${questionType}`,
          metadata: { before: { amount: before.amount, enabled: before.enabled }, questionType },
        },
        tx,
      )
    return
  }
  const [before] = await tx
    .delete(learningRewardRules)
    .where(eq(learningRewardRules.eventCode, eventCode))
    .returning()
  if (!before) return
  await appendAuditLog(
    actor,
    {
      action: 'reward_rule.deleted',
      targetType: 'reward_rule',
      targetId: eventCode,
      metadata: {
        before: {
          amount: before.amount,
          thresholdPercent: before.thresholdPercent,
          enabled: before.enabled,
        },
      },
    },
    tx,
  )
}
