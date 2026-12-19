import 'server-only'
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import { wordbookReleaseItems, wordbookReleases, wordbooks } from '@/db/schema'
import { type AdminRole, hasAdminPermission } from '@/modules/auth/roles'
import {
  effectiveStoreItem,
  type MembershipKind,
  type StoreConfiguration,
  type StoreOffer,
  storeConfigurationSchema,
} from '@/modules/purchases/domain'
import {
  getStoreConfiguration,
  listStoreConfiguration,
  SystemParameterError,
  saveStoreConfiguration,
} from '@/modules/system-parameters/service'

type Actor = { adminUserId: string; role: AdminRole; requestId?: string }
export type TierInput = {
  id?: string
  /** The item ID the edit form opened with; a switch since then rejects the stale form. */
  currentProductId?: string
  productId: string
  name: string
  priceFen: number
  scheduledSwitch: StoreOffer['scheduledSwitch']
}
export type StoreSettings = {
  memberships: Record<MembershipKind, StoreOffer & { suggestedNextProductId: string }>
  tiers: Array<StoreConfiguration['tiers'][number] & { suggestedNextProductId: string }>
  /** Default ID for a new tier; operators may replace it with a registered WeChat item ID. */
  suggestedNewTierProductId: string
  wordbooks: Array<{
    wordbookId: string
    name: string
    tierId: string | null
    hasRelease: boolean
    onSale: boolean
    availability: 'paid' | 'free' | 'archived'
  }>
  revision: number | null
}

function productId() {
  return randomBytes(10).toString('hex')
}

function productIdGenerator(value: StoreConfiguration) {
  const used = new Set(
    [...Object.values(value.memberships), ...value.tiers].flatMap((offer) => [
      offer.currentItem.productId,
      ...(offer.scheduledSwitch ? [offer.scheduledSwitch.item.productId] : []),
    ]),
  )
  return () => {
    let id = productId()
    while (used.has(id)) id = productId()
    used.add(id)
    return id
  }
}

/** Completed switches become the edit baseline; no database write is needed at the deadline. */
function editableOffer<T extends StoreOffer>(offer: T, at: Date): T {
  return {
    ...offer,
    currentItem: effectiveStoreItem(offer, at),
    scheduledSwitch:
      offer.scheduledSwitch && Date.parse(offer.scheduledSwitch.switchAt) > at.getTime()
        ? offer.scheduledSwitch
        : null,
  }
}

export async function listStoreSettings(actor: Actor): Promise<StoreSettings> {
  const { value, revision } = await listStoreConfiguration(actor)
  const at = new Date()
  const nextProductId = productIdGenerator(value)
  const memberships = {
    quarterly: {
      ...editableOffer(value.memberships.quarterly, at),
      suggestedNextProductId: nextProductId(),
    },
    yearly: {
      ...editableOffer(value.memberships.yearly, at),
      suggestedNextProductId: nextProductId(),
    },
  }
  const tiers = value.tiers.map((tier) => ({
    ...editableOffer(tier, at),
    suggestedNextProductId: nextProductId(),
  }))
  const books = await db
    .select({
      id: wordbooks.id,
      name: wordbooks.name,
      accessTier: wordbooks.accessTier,
      archivedAt: wordbooks.archivedAt,
    })
    .from(wordbooks)
    .where(
      or(
        and(eq(wordbooks.accessTier, 'paid'), isNull(wordbooks.archivedAt)),
        inArray(wordbooks.id, Object.keys(value.wordbookTiers)),
      ),
    )
    .orderBy(asc(wordbooks.name))
  const releases = books.length
    ? await db
        .select({ wordbookId: wordbookReleases.wordbookId })
        .from(wordbookReleases)
        .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
        .where(
          and(
            eq(wordbookReleases.environment, getServerEnvironment().APP_ENV),
            eq(wordbookReleases.status, 'active'),
            inArray(
              wordbookReleases.wordbookId,
              books.map((book) => book.id),
            ),
          ),
        )
        .groupBy(wordbookReleases.wordbookId)
    : []
  const published = new Set(releases.map((release) => release.wordbookId))
  return {
    memberships,
    tiers,
    suggestedNewTierProductId: nextProductId(),
    wordbooks: books.map((book) => {
      const tierId = value.wordbookTiers[book.id] ?? null
      const tier = tiers.find((entry) => entry.id === tierId && entry.active)
      return {
        wordbookId: book.id,
        name: book.name,
        tierId,
        hasRelease: published.has(book.id),
        onSale: Boolean(
          tier?.listed &&
            published.has(book.id) &&
            book.accessTier === 'paid' &&
            book.archivedAt === null,
        ),
        availability:
          book.archivedAt !== null
            ? ('archived' as const)
            : book.accessTier === 'paid'
              ? ('paid' as const)
              : ('free' as const),
      }
    }),
    revision,
  }
}

/** Tier options for wordbook edit sheets; null for actors who cannot change store pricing. */
export async function getWordbookPricingCatalog(actor: Actor) {
  if (!hasAdminPermission(actor.role, { rewardRule: ['write'] })) return null
  const { value, revision } = await listStoreConfiguration(actor)
  const at = new Date()
  return {
    revision,
    tiers: value.tiers
      .filter((entry) => entry.active)
      .map((entry) => ({ id: entry.id, ...effectiveStoreItem(entry, at) })),
    wordbookTiers: value.wordbookTiers,
  }
}

/** Content readers may see the effective sale state; only store writers receive edit options. */
export async function getWordbookStoreDetails(actor: Actor, wordbookId: string) {
  if (!hasAdminPermission(actor.role, { content: ['read'] }))
    throw new SystemParameterError('当前角色无权查看词本')
  const canWrite = hasAdminPermission(actor.role, { rewardRule: ['write'] })
  const { value, revision } = canWrite
    ? await listStoreConfiguration(actor)
    : { value: await getStoreConfiguration(), revision: null }
  const at = new Date()
  const tierId = value.wordbookTiers[wordbookId] ?? null
  const tier = value.tiers.find((entry) => entry.id === tierId && entry.active)
  const [release] = await db
    .select({ id: wordbookReleases.id })
    .from(wordbookReleases)
    .innerJoin(wordbookReleaseItems, eq(wordbookReleaseItems.releaseId, wordbookReleases.id))
    .where(
      and(
        eq(wordbookReleases.wordbookId, wordbookId),
        eq(wordbookReleases.environment, getServerEnvironment().APP_ENV),
        eq(wordbookReleases.status, 'active'),
      ),
    )
    .limit(1)
  return {
    item: tier ? effectiveStoreItem(tier, at) : null,
    reason: !release
      ? '无 Active Release'
      : !tier
        ? '未指定价位'
        : !tier.listed
          ? '价位未上架'
          : null,
    editor: canWrite
      ? {
          tierId,
          revision,
          tiers: value.tiers
            .filter((entry) => entry.active)
            .map((entry) => ({
              id: entry.id,
              ...effectiveStoreItem(entry, at),
            })),
        }
      : undefined,
  }
}

async function save(actor: Actor, value: StoreConfiguration, revision: number | null) {
  const parsed = storeConfigurationSchema.safeParse(value)
  if (!parsed.success)
    throw new SystemParameterError(parsed.error.issues[0]?.message ?? '商品配置无效')
  await saveStoreConfiguration(actor, parsed.data, revision)
}

function confirmListedChange(previous: StoreOffer, next: StoreOffer, confirmed: boolean) {
  if (
    previous.listed &&
    !confirmed &&
    JSON.stringify([previous.currentItem, previous.scheduledSwitch]) !==
      JSON.stringify([next.currentItem, next.scheduledSwitch])
  )
    throw new SystemParameterError('请先核对微信道具与价格，并确认修改已上架商品')
}
function validateFutureSwitch(offer: StoreOffer, at: Date) {
  if (offer.scheduledSwitch && Date.parse(offer.scheduledSwitch.switchAt) <= at.getTime())
    throw new SystemParameterError('请选择未来的切换时间')
}

export async function saveMembershipSettings(
  actor: Actor,
  memberships: StoreConfiguration['memberships'],
  revision: number | null,
  confirmed = false,
  /** Current item IDs the edit form opened with; a switch since then rejects the stale form. */
  openedProductIds?: Record<MembershipKind, string>,
) {
  const { value } = await listStoreConfiguration(actor)
  const at = new Date()
  for (const kind of ['quarterly', 'yearly'] as const) {
    const previous = editableOffer(value.memberships[kind], at)
    if (openedProductIds && openedProductIds[kind] !== previous.currentItem.productId)
      throw new SystemParameterError('会员道具已切换，请重新打开编辑')
    if (memberships[kind].listed !== previous.listed)
      throw new SystemParameterError('请通过上下架操作修改状态')
    validateFutureSwitch(memberships[kind], at)
    confirmListedChange(previous, memberships[kind], confirmed)
  }
  const offer = ({ currentItem, scheduledSwitch, listed }: StoreOffer): StoreOffer => ({
    currentItem,
    scheduledSwitch,
    listed,
  })
  await save(
    actor,
    {
      ...value,
      memberships: {
        quarterly: offer(memberships.quarterly),
        yearly: offer(memberships.yearly),
      },
    },
    revision,
  )
}

export async function savePriceTier(
  actor: Actor,
  input: TierInput,
  revision: number | null,
  confirmed = false,
) {
  const { value } = await listStoreConfiguration(actor)
  const at = new Date()
  const existing = input.id ? value.tiers.find((tier) => tier.id === input.id) : undefined
  if (input.id && !existing?.active) throw new SystemParameterError('价位不存在或已停用')
  const previous = existing ? editableOffer(existing, at) : undefined
  if (previous && input.currentProductId !== previous.currentItem.productId)
    throw new SystemParameterError('价位道具已切换，请重新打开编辑')
  const tier = {
    id: previous?.id ?? randomUUID(),
    active: true,
    listed: previous?.listed ?? false,
    currentItem: {
      productId: input.productId,
      name: input.name,
      priceFen: input.priceFen,
    },
    scheduledSwitch: input.scheduledSwitch,
  }
  const names = new Set([tier.currentItem.name.trim(), tier.scheduledSwitch?.item.name.trim()])
  if (
    value.tiers.some(
      (other) =>
        other.active &&
        other.id !== tier.id &&
        (names.has(other.currentItem.name.trim()) ||
          (other.scheduledSwitch && names.has(other.scheduledSwitch.item.name.trim()))),
    )
  )
    throw new SystemParameterError('道具名称与其他启用价位重复，请使用不同名称')
  validateFutureSwitch(tier, at)
  if (previous) confirmListedChange(previous, tier, confirmed)
  await save(
    actor,
    { ...value, tiers: [...value.tiers.filter((entry) => entry.id !== tier.id), tier] },
    revision,
  )
}

export async function setStoreOfferListed(
  actor: Actor,
  target: MembershipKind | string,
  listed: boolean,
  revision: number | null,
) {
  const { value } = await listStoreConfiguration(actor)
  if (target === 'quarterly' || target === 'yearly') {
    value.memberships[target] = { ...value.memberships[target], listed }
  } else {
    const tier = value.tiers.find((entry) => entry.id === target && entry.active)
    if (!tier) throw new SystemParameterError('价位不存在或已停用')
    tier.listed = listed
  }
  await save(actor, value, revision)
}

export async function deactivatePriceTier(actor: Actor, tierId: string, revision: number | null) {
  const { value } = await listStoreConfiguration(actor)
  const tier = value.tiers.find((entry) => entry.id === tierId && entry.active)
  if (!tier) throw new SystemParameterError('价位不存在或已停用')
  const assignedIds = Object.entries(value.wordbookTiers)
    .filter(([, assignedTier]) => assignedTier === tierId)
    .map(([id]) => id)
  if (assignedIds.length) {
    const [book] = await db
      .select({ id: wordbooks.id })
      .from(wordbooks)
      .where(
        and(
          inArray(wordbooks.id, assignedIds),
          eq(wordbooks.accessTier, 'paid'),
          isNull(wordbooks.archivedAt),
        ),
      )
      .limit(1)
    if (book) throw new SystemParameterError('仍有词本使用此价位，无法停用')
    for (const id of assignedIds) delete value.wordbookTiers[id]
  }
  tier.active = false
  tier.listed = false
  await save(actor, value, revision)
}
