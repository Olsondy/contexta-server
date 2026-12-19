import { and, eq, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learnerAccounts } from '@/db/schema/learner-identity'
import { learningAccountLevels, learningBuddyFormLevels } from '@/db/schema/learning-progression'
import { learningRewardTransactions } from '@/db/schema/learning-rewards'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { hasAdminPermission } from '@/modules/auth/roles'
import {
  type RewardRuleActor,
  RewardRuleError,
} from '@/modules/learning-rewards/admin-rule-service'
import { readBuddyNames } from '@/modules/learning-rewards/buddy-names'
import {
  accountLevelForXp,
  type BuddyProgression,
  maximumAccountLevel,
  registeredAdvancedBuddyForms,
} from '@/modules/learning-rewards/buddy-progression'
import {
  lockProgressionConfiguration,
  readBuddyProgression,
} from '@/modules/learning-rewards/progression-repository'

const levelsSchema = z
  .array(
    z.strictObject({
      level: z.number().int().min(1).max(maximumAccountLevel),
      minimumXp: z.number().int().min(0).max(2_147_483_647),
    }),
  )
  .min(1)
  .max(maximumAccountLevel)
const thresholdsSchema = z.strictObject({ levels: levelsSchema })
const configurationSchema = z.strictObject({
  levels: levelsSchema,
  forms: z.array(
    z.strictObject({
      buddyId: z.string().min(1),
      formId: z.string().min(1),
      requiredLevel: z.number().int().min(1).max(maximumAccountLevel),
    }),
  ),
})

function assertAdmin(actor: RewardRuleActor, permission: 'read' | 'write') {
  if (!hasAdminPermission(actor.role, { rewardRule: [permission] }))
    throw new RewardRuleError('当前角色无权管理等级设置', 'INSUFFICIENT_PERMISSION')
}

function invalid(field: string, message: string): never {
  throw new RewardRuleError('请检查等级设置', 'INVALID_INPUT', { [field]: [message] })
}

function parsed<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (result.success) return result.data
  const fieldErrors: Record<string, string[]> = {}
  for (const issue of result.error.issues) {
    fieldErrors[issue.path.join('.')] = ['请输入有效的整数，并检查等级与 XP 范围']
  }
  throw new RewardRuleError('请检查等级设置', 'INVALID_INPUT', fieldErrors)
}

function checkLevels(levels: z.infer<typeof levelsSchema>) {
  for (const [index, entry] of levels.entries()) {
    if (entry.level !== index + 1) invalid('levels', '请从 Lv 1 起连续配置等级')
    if (index === 0 && entry.minimumXp !== 0)
      invalid('levels.0.minimumXp', 'Lv 1 的累计 XP 必须为 0')
    const previous = levels[index - 1]
    if (previous && entry.minimumXp <= previous.minimumXp)
      invalid(`levels.${index}.minimumXp`, '累计 XP 必须高于上一级')
  }
}

/** Writes a checked configuration; `forms: null` keeps the advanced form levels as they are. */
async function writeConfiguration(
  tx: DbTransaction,
  actor: RewardRuleActor,
  before: BuddyProgression,
  levels: z.infer<typeof levelsSchema>,
  forms: z.infer<typeof configurationSchema>['forms'] | null,
) {
  const totals = await tx
    .select({
      xp: sql<string>`coalesce(sum(${learningRewardTransactions.amount}), 0)`,
    })
    .from(learnerAccounts)
    .leftJoin(
      learningRewardTransactions,
      and(
        eq(learningRewardTransactions.accountId, learnerAccounts.id),
        eq(learningRewardTransactions.unit, 'xp'),
      ),
    )
    .where(eq(learnerAccounts.status, 'active'))
    .groupBy(learnerAccounts.id)
  if (
    totals.some(
      ({ xp }) =>
        (accountLevelForXp(before, Number(xp)) ?? 0) >
        (accountLevelForXp({ levels, forms: [] }, Number(xp)) ?? 0),
    )
  ) {
    invalid('levels', '此修改会使活动账户降级，请降低门槛或保留已有等级')
  }
  const at = new Date()
  for (const entry of levels) {
    await tx
      .insert(learningAccountLevels)
      .values({ ...entry, updatedAt: at })
      .onConflictDoUpdate({
        target: learningAccountLevels.level,
        set: { minimumXp: entry.minimumXp, updatedAt: at },
      })
  }
  if (forms) {
    // Configuration rows are mutable; permanent unlocks and audit history are preserved.
    await tx.delete(learningBuddyFormLevels)
    if (forms.length > 0)
      await tx
        .insert(learningBuddyFormLevels)
        .values(forms.map((form) => ({ ...form, updatedAt: at })))
  }
  await tx.delete(learningAccountLevels).where(
    notInArray(
      learningAccountLevels.level,
      levels.map((entry) => entry.level),
    ),
  )
  await appendAuditLog(
    actor,
    {
      action: 'account_progression.updated',
      targetType: 'account_progression',
      targetId: 'global',
      metadata: { before, after: { levels, forms: forms ?? before.forms } },
    },
    tx,
  )
}

export const adminProgressionService = {
  async list(actor: RewardRuleActor) {
    assertAdmin(actor, 'read')
    const [progression, names] = await Promise.all([
      db.transaction((tx) => readBuddyProgression(tx)),
      readBuddyNames(db),
    ])
    return {
      levels: progression.levels,
      maximumLevel: maximumAccountLevel,
      forms: registeredAdvancedBuddyForms.map((form) => ({
        ...form,
        name: names.form(form.buddyId, form.formId),
        buddyName: names.buddy(form.buddyId),
        requiredLevel:
          progression.forms.find(
            (item) => item.buddyId === form.buddyId && item.formId === form.formId,
          )?.requiredLevel ?? null,
      })),
    }
  },
  /** XP thresholds only; advanced form levels are edited with each buddy (ADR 0050). */
  async saveLevels(raw: unknown, actor: RewardRuleActor) {
    assertAdmin(actor, 'write')
    const { levels } = parsed(thresholdsSchema, raw)
    checkLevels(levels)
    await db.transaction(async (tx) => {
      await lockProgressionConfiguration(tx, true)
      const before = await readBuddyProgression(tx)
      const blocked = before.forms.filter((form) => form.requiredLevel > levels.length)
      if (blocked.length) {
        const names = await readBuddyNames(tx)
        invalid(
          'levels',
          `${blocked
            .map(
              (form) =>
                `${names.buddy(form.buddyId)}·${names.form(form.buddyId, form.formId)}需要 Lv ${form.requiredLevel}`,
            )
            .join('，')}，请先在伙伴定义中调低所需等级`,
        )
      }
      await writeConfiguration(tx, actor, before, levels, null)
    })
  },
  /** The full configuration, used by parameter initialization. */
  async save(raw: unknown, actor: RewardRuleActor) {
    assertAdmin(actor, 'write')
    const input = parsed(configurationSchema, raw)
    checkLevels(input.levels)
    const keys = new Set<string>()
    for (const [index, form] of input.forms.entries()) {
      const key = `${form.buddyId}:${form.formId}`
      if (
        keys.has(key) ||
        !registeredAdvancedBuddyForms.some(
          (entry) => entry.buddyId === form.buddyId && entry.formId === form.formId,
        )
      )
        invalid('forms', '只能配置已登记的进阶形态，每个形态只能配置一次')
      if (form.requiredLevel > input.levels.length)
        invalid(`forms.${index}.requiredLevel`, '所需等级必须在已配置的等级范围内')
      keys.add(key)
    }
    if (input.forms.length !== registeredAdvancedBuddyForms.length)
      invalid('forms', '请为每个进阶形态配置所需等级')

    await db.transaction(async (tx) => {
      await lockProgressionConfiguration(tx, true)
      const before = await readBuddyProgression(tx)
      await writeConfiguration(tx, actor, before, input.levels, input.forms)
    })
  },
}
