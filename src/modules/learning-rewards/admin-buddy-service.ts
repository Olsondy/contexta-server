import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/db/client'
import { learningBuddyFormLevels } from '@/db/schema/learning-progression'
import {
  learningBuddyCatalog,
  learningBuddyFormNames,
  learningBuddyNames,
} from '@/db/schema/learning-rewards'
import { appendAuditLog, type DbTransaction } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import {
  type BuddyNames,
  buddyDisplayNameSchema,
  defaultBuddyFormName,
  readBuddyNames,
} from '@/modules/learning-rewards/buddy-names'
import {
  type BuddyProgression,
  maximumAccountLevel,
  registeredAdvancedBuddyForms,
} from '@/modules/learning-rewards/buddy-progression'
import {
  basicBuddyFormId,
  buddyDefinitions,
  findBuddy,
} from '@/modules/learning-rewards/buddy-registry'
import {
  lockProgressionConfiguration,
  readBuddyProgression,
} from '@/modules/learning-rewards/progression-repository'

export type BuddyCatalogActor = { adminUserId: string; role: AdminRole; requestId?: string }

export class BuddyCatalogError extends Error {
  constructor(
    message: string,
    readonly code: 'INSUFFICIENT_PERMISSION' | 'INVALID_INPUT',
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message)
  }
}

const levelMessage = `请输入 1 至 ${maximumAccountLevel} 之间的整数`
const inputSchema = z.strictObject({
  buddyId: z.string().min(1),
  name: buddyDisplayNameSchema.optional(),
  forms: z
    .array(
      z.strictObject({
        formId: z.string().min(1),
        name: buddyDisplayNameSchema,
        requiredLevel: z
          .number({ error: levelMessage })
          .int({ error: levelMessage })
          .min(1, { error: levelMessage })
          .max(maximumAccountLevel, { error: levelMessage })
          .optional(),
      }),
    )
    .optional(),
  pricePoints: z.number().int().min(1).max(1_000_000).optional(),
  enabled: z.boolean().optional(),
})

function assertAdmin(actor: BuddyCatalogActor, permission: 'read' | 'write') {
  if (!hasAdminPermission(actor.role, { buddyCatalog: [permission] })) {
    throw new BuddyCatalogError('当前角色无权管理伙伴商品', 'INSUFFICIENT_PERMISSION')
  }
}

function invalid(field: string, message: string): never {
  throw new BuddyCatalogError('请检查伙伴定义', 'INVALID_INPUT', { [field]: [message] })
}

function registeredFormIds(buddyId: string) {
  return [
    basicBuddyFormId,
    ...registeredAdvancedBuddyForms
      .filter((form) => form.buddyId === buddyId)
      .map((form) => form.formId),
  ]
}

function requiredLevelOf(progression: BuddyProgression, buddyId: string, formId: string) {
  return (
    progression.forms.find((form) => form.buddyId === buddyId && form.formId === formId)
      ?.requiredLevel ?? null
  )
}

function snapshot(
  buddyId: string,
  names: BuddyNames,
  row: typeof learningBuddyCatalog.$inferSelect | undefined,
  progression: BuddyProgression,
) {
  const definition = findBuddy(buddyId)
  return {
    name: names.buddy(buddyId),
    forms: registeredFormIds(buddyId).map((formId) => ({
      formId,
      name: names.form(buddyId, formId),
      ...(formId === basicBuddyFormId
        ? {}
        : { requiredLevel: requiredLevelOf(progression, buddyId, formId) }),
    })),
    ...(definition?.acquisition === 'redeem'
      ? {
          pricePoints: row?.pricePoints ?? definition.initialPricePoints,
          enabled: row?.enabled ?? true,
        }
      : {}),
  }
}

export async function listBuddyCatalog(actor: BuddyCatalogActor) {
  assertAdmin(actor, 'read')
  const [rows, names, progression] = await Promise.all([
    db.select().from(learningBuddyCatalog),
    readBuddyNames(db),
    db.transaction((tx) => readBuddyProgression(tx)),
  ])
  const byId = new Map(rows.map((row) => [row.buddyId, row]))
  return buddyDefinitions.map((definition) => {
    const row = byId.get(definition.id)
    return {
      id: definition.id,
      kind: definition.kind,
      acquisition: definition.acquisition,
      name: names.buddy(definition.id),
      defaultName: definition.name,
      forms: registeredFormIds(definition.id).map((formId) => ({
        formId,
        name: names.form(definition.id, formId),
        defaultName: defaultBuddyFormName(definition.id, formId),
        /** Null for the basic form, which comes with the buddy. */
        requiredLevel:
          formId === basicBuddyFormId ? null : requiredLevelOf(progression, definition.id, formId),
      })),
      /** Advanced forms may only require a level that is configured now. */
      maximumLevel: progression.levels.length,
      pricePoints:
        definition.acquisition === 'redeem'
          ? (row?.pricePoints ?? definition.initialPricePoints)
          : 0,
      enabled: definition.acquisition === 'redeem' ? (row?.enabled ?? true) : true,
      updatedAt: row?.updatedAt ?? null,
    }
  })
}

/** A name equal to the code default removes the override, so the registry stays the source. */
async function saveName(
  tx: DbTransaction,
  buddyId: string,
  formId: string | null,
  name: string,
  at: Date,
) {
  if (formId === null) {
    const where = eq(learningBuddyNames.buddyId, buddyId)
    if (name === findBuddy(buddyId)?.name) return tx.delete(learningBuddyNames).where(where)
    return tx
      .insert(learningBuddyNames)
      .values({ buddyId, name, updatedAt: at })
      .onConflictDoUpdate({ target: learningBuddyNames.buddyId, set: { name, updatedAt: at } })
  }
  const where = and(
    eq(learningBuddyFormNames.buddyId, buddyId),
    eq(learningBuddyFormNames.formId, formId),
  )
  if (name === defaultBuddyFormName(buddyId, formId))
    return tx.delete(learningBuddyFormNames).where(where)
  return tx
    .insert(learningBuddyFormNames)
    .values({ buddyId, formId, name, updatedAt: at })
    .onConflictDoUpdate({
      target: [learningBuddyFormNames.buddyId, learningBuddyFormNames.formId],
      set: { name, updatedAt: at },
    })
}

export async function saveBuddyCatalogItem(raw: unknown, actor: BuddyCatalogActor) {
  assertAdmin(actor, 'write')
  const parsed = inputSchema.safeParse(raw)
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.')
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message]
    }
    throw new BuddyCatalogError('请检查伙伴定义', 'INVALID_INPUT', fieldErrors)
  }
  const input = parsed.data
  const definition = findBuddy(input.buddyId)
  if (!definition) invalid('buddyId', '只能修改已注册的伙伴')
  const paid = definition.acquisition === 'redeem'
  if (!paid && (input.pricePoints !== undefined || input.enabled !== undefined))
    invalid('pricePoints', '免费伙伴没有兑换价格和上架状态')
  if (paid && (input.pricePoints === undefined) !== (input.enabled === undefined))
    invalid('pricePoints', '请同时提交兑换价格与上架状态')
  const formIds = registeredFormIds(definition.id)
  const formNames = input.forms ?? []
  for (const [index, form] of formNames.entries()) {
    if (
      !formIds.includes(form.formId) ||
      formNames.findIndex((item) => item.formId === form.formId) !== index
    )
      invalid(`forms.${index}.name`, '只能修改已登记的形态，每个形态只能提交一次')
    if (form.formId === basicBuddyFormId && form.requiredLevel !== undefined)
      invalid(`forms.${index}.requiredLevel`, '基础形态随伙伴获得，没有所需等级')
  }

  await db.transaction(async (tx) => {
    // Serialized with level threshold saves, which reject removing a level a form still needs.
    await lockProgressionConfiguration(tx, true)
    const progression = await readBuddyProgression(tx)
    const [row] = await tx
      .select()
      .from(learningBuddyCatalog)
      .where(eq(learningBuddyCatalog.buddyId, definition.id))
      .limit(1)
    const before = snapshot(definition.id, await readBuddyNames(tx), row, progression)
    const at = new Date()
    for (const [index, form] of formNames.entries()) {
      if (form.requiredLevel === undefined) continue
      if (form.requiredLevel > progression.levels.length)
        invalid(
          `forms.${index}.requiredLevel`,
          `所需等级必须在已配置的等级范围内（最高 Lv ${progression.levels.length}）`,
        )
      await tx
        .insert(learningBuddyFormLevels)
        .values({
          buddyId: definition.id,
          formId: form.formId,
          requiredLevel: form.requiredLevel,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: [learningBuddyFormLevels.buddyId, learningBuddyFormLevels.formId],
          set: { requiredLevel: form.requiredLevel, updatedAt: at },
        })
    }
    if (paid && input.pricePoints !== undefined && input.enabled !== undefined) {
      const value = { pricePoints: input.pricePoints, enabled: input.enabled, updatedAt: at }
      await tx
        .insert(learningBuddyCatalog)
        .values({ buddyId: definition.id, ...value })
        .onConflictDoUpdate({ target: learningBuddyCatalog.buddyId, set: value })
    }
    if (input.name !== undefined) await saveName(tx, definition.id, null, input.name, at)
    for (const form of formNames) await saveName(tx, definition.id, form.formId, form.name, at)
    const [after] = await tx
      .select()
      .from(learningBuddyCatalog)
      .where(eq(learningBuddyCatalog.buddyId, definition.id))
      .limit(1)
    await appendAuditLog(
      actor,
      {
        action: 'buddy_catalog.updated',
        targetType: 'buddy',
        targetId: definition.id,
        metadata: {
          before,
          after: snapshot(
            definition.id,
            await readBuddyNames(tx),
            after,
            await readBuddyProgression(tx),
          ),
        },
      },
      tx,
    )
  })
}
