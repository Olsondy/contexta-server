import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { learningBadgeAssetVersions, learningBadgeDefinitions } from '@/db/schema/badge-definitions'
import { learningRewardBadges } from '@/db/schema/learning-rewards'
import { appendAuditLog } from '@/modules/audit/service'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import {
  BadgeImageError,
  createBadgeLocalStore,
  prepareBadgeImage,
} from '@/modules/badge-assets/local-store'
import { lockBadgeConfiguration, readBadgeCatalog } from './badge-catalog-repository'
import {
  type BadgeDefinition,
  badgeActions,
  badgeIdSchema,
  configurableBadgeActions,
  cumulativeBadgeActions,
  defaultBadgeDefinitions,
  persistedBadgeAction,
} from './badge-definition'

export type BadgeCatalogActor = { adminUserId: string; role: AdminRole; requestId?: string }
export type AdminBadgeDefinition = BadgeDefinition & {
  canDelete: boolean
  defaultName?: string
  defaultDescription?: string
  defaultAssetVersion?: string
}
export class BadgeCatalogError extends Error {
  constructor(
    message: string,
    readonly code: 'INSUFFICIENT_PERMISSION' | 'INVALID_INPUT',
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message)
  }
}
function authorize(actor: BadgeCatalogActor, permission: 'read' | 'write') {
  if (!hasAdminPermission(actor.role, { badgeCatalog: [permission] })) {
    throw new BadgeCatalogError('当前角色无权管理勋章定义', 'INSUFFICIENT_PERMISSION')
  }
}
const inputSchema = z
  .strictObject({
    badgeId: badgeIdSchema.optional(),
    name: z.string().trim().min(1, '请输入勋章名称').max(20, '名称最多 20 个字符'),
    description: z.string().trim().min(1, '请输入勋章说明').max(100, '说明最多 100 个字符'),
    material: z.enum(['silver', 'gold']),
    action: z.enum(badgeActions),
    threshold: z.number().int().min(1).max(99999),
    resetText: z.boolean().optional(),
    resetImage: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    if (!cumulativeBadgeActions.includes(value.action) && value.threshold !== 1) {
      context.addIssue({ code: 'custom', path: ['threshold'], message: '此动作仅支持首次发生' })
    }
  })
export function badgeLocalStore() {
  return createBadgeLocalStore(getServerEnvironment().BADGE_ASSETS_LOCAL_ROOT)
}
export async function listBadgeCatalog(actor: BadgeCatalogActor): Promise<AdminBadgeDefinition[]> {
  authorize(actor, 'read')
  await badgeLocalStore().initializeDefaults()
  return db.transaction(async (tx) => {
    await lockBadgeConfiguration(tx, 'read')
    const [catalog, definitions, awards] = await Promise.all([
      readBadgeCatalog(tx),
      tx
        .select({
          id: learningBadgeDefinitions.id,
          hasBeenGranted: learningBadgeDefinitions.hasBeenGranted,
        })
        .from(learningBadgeDefinitions),
      tx
        .select({ id: learningRewardBadges.badgeId })
        .from(learningRewardBadges)
        .groupBy(learningRewardBadges.badgeId),
    ])
    const granted = new Set(
      [...definitions.filter((item) => item.hasBeenGranted), ...awards].map((item) => item.id),
    )
    return catalog.map((item) => {
      const initial = defaultBadgeDefinitions.find((entry) => entry.id === item.id)
      return {
        ...item,
        canDelete: !item.builtin && !granted.has(item.id),
        ...(initial
          ? {
              defaultName: initial.name,
              defaultDescription: initial.description,
              defaultAssetVersion: initial.assetVersion,
            }
          : {}),
      }
    })
  })
}
export async function saveBadgeDefinition(
  actor: BadgeCatalogActor,
  rawInput: unknown,
  image?: Uint8Array,
): Promise<void> {
  authorize(actor, 'write')
  const parsed = inputSchema.safeParse(rawInput)
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? 'form')
      fieldErrors[key] ??= []
      fieldErrors[key].push(issue.message)
    }
    throw new BadgeCatalogError('请检查勋章定义', 'INVALID_INPUT', fieldErrors)
  }
  const input = parsed.data
  let pair: Awaited<ReturnType<typeof prepareBadgeImage>> | undefined
  if (image) {
    if (input.resetImage)
      throw new BadgeCatalogError('请选择上传或恢复默认图片', 'INVALID_INPUT', {
        image: ['不能同时上传与恢复默认'],
      })
    try {
      pair = await prepareBadgeImage(image)
    } catch (error) {
      if (!(error instanceof BadgeImageError)) throw error
      throw new BadgeCatalogError(error.message, 'INVALID_INPUT', { image: [error.message] })
    }
  }
  const store = badgeLocalStore()
  await store.initializeDefaults()
  await db.transaction(async (tx) => {
    await lockBadgeConfiguration(tx, 'write')
    const catalog = await readBadgeCatalog(tx)
    const existing = input.badgeId ? catalog.find((item) => item.id === input.badgeId) : undefined
    if (input.badgeId && !existing)
      throw new BadgeCatalogError('勋章不存在，请刷新后重试', 'INVALID_INPUT')
    const initial = defaultBadgeDefinitions.find((item) => item.id === input.badgeId)
    if (
      initial &&
      (initial.material !== input.material ||
        initial.action !== input.action ||
        initial.threshold !== input.threshold)
    ) {
      throw new BadgeCatalogError('初始勋章的等级和获得条件不可修改', 'INVALID_INPUT')
    }
    if (!initial && !configurableBadgeActions.some((action) => action === input.action))
      throw new BadgeCatalogError('此动作仅用于固定内置勋章', 'INVALID_INPUT')
    if (!initial && (input.resetText || input.resetImage))
      throw new BadgeCatalogError('新增勋章没有默认值', 'INVALID_INPUT')
    if (!existing && !pair)
      throw new BadgeCatalogError('请上传勋章图片', 'INVALID_INPUT', { image: ['请选择 PNG 图片'] })
    const id = existing?.id ?? `badge_${randomUUID()}`
    const assetVersion = pair
      ? await store.publish(id, pair)
      : input.resetImage
        ? initial?.assetVersion
        : existing?.assetVersion
    if (!assetVersion) throw new Error('Badge image pair is required')
    const definition = {
      id,
      name: input.resetText ? (initial?.name ?? input.name) : input.name,
      description: input.resetText
        ? (initial?.description ?? input.description)
        : input.description,
      material: input.material,
      action: input.action,
      threshold: input.threshold,
      assetVersion,
    }
    // Nulls clear built-in overrides: future code defaults remain authoritative.
    const clearText = Boolean(
      initial &&
        (input.resetText ||
          (definition.name === initial.name && definition.description === initial.description)),
    )
    const stored = {
      ...definition,
      action: persistedBadgeAction({ builtin: Boolean(initial), action: definition.action }),
      name: clearText ? null : definition.name,
      description: clearText ? null : definition.description,
      assetVersion: initial && assetVersion === initial.assetVersion ? null : assetVersion,
    }
    await tx
      .insert(learningBadgeDefinitions)
      .values(stored)
      .onConflictDoUpdate({
        target: learningBadgeDefinitions.id,
        set: { ...stored, updatedAt: new Date() },
      })
    await tx
      .insert(learningBadgeAssetVersions)
      .values({ badgeId: id, version: assetVersion })
      .onConflictDoNothing()
    await appendAuditLog(
      actor,
      {
        action: existing ? 'badgeDefinition.update' : 'badgeDefinition.create',
        targetType: 'badgeDefinition',
        targetId: id,
        metadata: { before: existing ?? null, after: definition },
      },
      tx,
    )
  })
}

function validBadgeId(rawId: unknown) {
  const parsed = badgeIdSchema.safeParse(rawId)
  if (!parsed.success) throw new BadgeCatalogError('勋章标识无效，请刷新后重试', 'INVALID_INPUT')
  return parsed.data
}

export async function setBadgeEnabled(
  actor: BadgeCatalogActor,
  rawId: unknown,
  rawEnabled: unknown,
): Promise<void> {
  authorize(actor, 'write')
  const id = validBadgeId(rawId)
  if (typeof rawEnabled !== 'boolean')
    throw new BadgeCatalogError('请选择启用或停用', 'INVALID_INPUT')
  await db.transaction(async (tx) => {
    await lockBadgeConfiguration(tx, 'write')
    const entry = (await readBadgeCatalog(tx)).find((item) => item.id === id)
    if (!entry) throw new BadgeCatalogError('勋章不存在，请刷新后重试', 'INVALID_INPUT')
    if (entry.enabled === rawEnabled) return
    await tx
      .insert(learningBadgeDefinitions)
      .values({
        id,
        name: entry.builtin ? null : entry.name,
        description: entry.builtin ? null : entry.description,
        material: entry.material,
        action: persistedBadgeAction(entry),
        threshold: entry.threshold,
        assetVersion: entry.builtin ? null : entry.assetVersion,
        enabled: rawEnabled,
      })
      .onConflictDoUpdate({
        target: learningBadgeDefinitions.id,
        set: { enabled: rawEnabled, updatedAt: new Date() },
      })
    await appendAuditLog(
      actor,
      {
        action: rawEnabled ? 'badgeDefinition.enable' : 'badgeDefinition.disable',
        targetType: 'badgeDefinition',
        targetId: id,
        metadata: { before: entry, after: { ...entry, enabled: rawEnabled } },
      },
      tx,
    )
  })
}

export async function deleteBadgeDefinition(
  actor: BadgeCatalogActor,
  rawId: unknown,
): Promise<void> {
  authorize(actor, 'write')
  const id = validBadgeId(rawId)
  await db.transaction(async (tx) => {
    await lockBadgeConfiguration(tx, 'write')
    const entry = (await readBadgeCatalog(tx)).find((item) => item.id === id)
    if (!entry) throw new BadgeCatalogError('勋章不存在，请刷新后重试', 'INVALID_INPUT')
    if (entry.builtin) throw new BadgeCatalogError('初始勋章不能删除，可以停用', 'INVALID_INPUT')
    const [definition] = await tx
      .select()
      .from(learningBadgeDefinitions)
      .where(eq(learningBadgeDefinitions.id, id))
      .limit(1)
    const [award] = await tx
      .select({ id: learningRewardBadges.badgeId })
      .from(learningRewardBadges)
      .where(eq(learningRewardBadges.badgeId, id))
      .limit(1)
    if (!definition || definition.hasBeenGranted || award)
      throw new BadgeCatalogError('该勋章已被获得，不能删除，可以停用', 'INVALID_INPUT')
    await tx.delete(learningBadgeAssetVersions).where(eq(learningBadgeAssetVersions.badgeId, id))
    await tx.delete(learningBadgeDefinitions).where(eq(learningBadgeDefinitions.id, id))
    await appendAuditLog(
      actor,
      {
        action: 'badgeDefinition.delete',
        targetType: 'badgeDefinition',
        targetId: id,
        metadata: { before: entry, after: null },
      },
      tx,
    )
  })
}
