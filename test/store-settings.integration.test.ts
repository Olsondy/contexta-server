import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from '@/db/client'
import * as audit from '@/modules/audit/service'
import * as roles from '@/modules/auth/roles'
import {
  setWordbookArchived,
  setWordbooksArchived,
  updateWordbook,
} from '@/modules/content/generation/wordbook-service'
import {
  effectiveStoreItem,
  membershipProductIds,
  storeConfigurationSchema,
  wordbookProductId,
} from '@/modules/purchases/domain'
import {
  deactivatePriceTier,
  getWordbookStoreDetails,
  listStoreSettings,
  saveMembershipSettings,
  savePriceTier,
  setStoreOfferListed,
  type TierInput,
} from '@/modules/purchases/store-settings'
import {
  listStoreConfiguration,
  SystemParameterError,
  saveStoreConfiguration,
} from '@/modules/system-parameters/service'
import { createWordbookEntitlementService } from '@/modules/wordbook-entitlements/service'
import { createTestContentTheme } from './fixtures/content-theme'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({ ...actual.getServerEnvironment(), APP_ENV: 'local' }),
  }
})

type Book = { id: string; themeId: string }
let adminId = ''
let requestId = ''
let large: Book
let small: Book
let unpublished: Book
let stagingOnly: Book
let archived: Book
const actor = () => ({ adminUserId: adminId, role: 'admin' as const, requestId })
type NewTierInput = Omit<TierInput, 'productId'> & { productId?: string }
const tierInput: NewTierInput = {
  name: '单本词本永久解锁·标准',
  priceFen: 2990,
  scheduledSwitch: null,
}
const switchAt = '2030-04-01T00:00:00.000Z'

async function publish(book: Book, size: number, version = 1, environment = 'local') {
  const [release] = await sql<Array<{ id: string }>>`insert into wordbook_releases
    (wordbook_id,environment,version,status,activated_at,created_by_admin_user_id,activated_by_admin_user_id)
    values (${book.id},${environment},${version},'active',now(),${adminId},${adminId}) returning id`
  if (!release) throw new Error('Test release missing')
  await sql`insert into wordbook_release_items (
    release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at)
    select ${release.id},word_id,id,row_number() over (order by id),'release-content-snapshot.v1',${'c'.repeat(64)},'{}'::jsonb,now()
    from word_revisions where theme_id=${book.themeId} order by id limit ${size}`
}

async function makeBook(name: string, accessTier: 'free' | 'paid', size: number | null) {
  const suffix = randomUUID()
  const { themeId, scopeId } = await createTestContentTheme(sql, adminId)
  const purpose = await ensureTestLearningPurpose(sql)
  const [book] = await sql<Array<{ id: string }>>`insert into wordbooks
    (code,name,title_en,purpose_id,theme_id,cover_preset_key,access_tier,created_by_admin_user_id)
    values (${`store-${suffix}`},${name},'Store',${purpose.id},${themeId},'arch-book',${accessTier},${adminId})
    returning id`
  if (!book) throw new Error('Test wordbook missing')
  const prefix = `store-${suffix}-`
  // Prepare enough revisions to publish across the removed 200-word threshold later.
  await sql`insert into words (lemma,normalized_lemma,created_by_admin_user_id)
    select ${prefix} || i, ${prefix} || i, ${adminId} from generate_series(1,200) i`
  await sql`insert into word_revisions (
    word_id,purpose_id,theme_id,theme_scope_revision_id,creation_method,revision_number,
    status,content_hash,created_by_admin_user_id,approved_by_admin_user_id,approved_at)
    select id,${purpose.id},${themeId},${scopeId},'manual',1,'approved',${'b'.repeat(64)},${adminId},${adminId},now()
    from words where lemma like ${`${prefix}%`}`
  const result = { ...book, themeId }
  if (size !== null) await publish(result, size)
  return result
}

async function createTier(input: NewTierInput = tierInput) {
  const { revision, suggestedNewTierProductId } = await listStoreSettings(actor())
  await savePriceTier(
    actor(),
    { ...input, productId: input.productId ?? suggestedNewTierProductId },
    revision,
  )
  const store = await listStoreSettings(actor())
  const tier = store.tiers.at(-1)
  if (!tier) throw new Error('Test tier missing')
  return tier
}

async function assignTier(
  currentActor: { adminUserId: string; role: roles.AdminRole; requestId?: string },
  wordbookId: string,
  tierId: string | null,
  revision: number | null,
) {
  return createWordbookEntitlementService().setWordbookAccessTier(
    currentActor,
    wordbookId,
    'paid',
    { tierId, revision },
  )
}

async function assign(bookId: string, tierId: string | null) {
  await assignTier(actor(), bookId, tierId, (await listStoreSettings(actor())).revision)
}
async function listOffer(target: string, listed = true) {
  await setStoreOfferListed(actor(), target, listed, (await listStoreSettings(actor())).revision)
}
async function audits() {
  return sql`select action,target_type,target_id,metadata from audit_logs where request_id=${requestId}`
}

beforeAll(async () => {
  const [admin] = await sql<
    Array<{ id: string }>
  >`select id from admin_users where role='admin' limit 1`
  if (!admin) throw new Error('Test administrator missing')
  adminId = admin.id
  large = await makeBook('A 付费大词本', 'paid', 200)
  small = await makeBook('B 付费小词本', 'paid', 199)
  unpublished = await makeBook('C 付费未发布', 'paid', null)
  stagingOnly = await makeBook('D 仅预发布环境', 'paid', null)
  await publish(stagingOnly, 1, 1, 'staging')
  await makeBook('E 免费词本', 'free', 1)
  archived = await makeBook('F 已归档词本', 'paid', 1)
  await sql`update wordbooks set archived_at=now() where id=${archived.id}`
})

beforeEach(async () => {
  requestId = `store-settings-${randomUUID()}`
  await sql`delete from system_parameter_overrides where key='store.virtual_payment'`
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
afterAll(async () => {
  await sql.end()
})

describe('price-tier store settings in PostgreSQL', () => {
  it('lists launch memberships and eligible paid books without inventing per-book prices or listings', async () => {
    const store = await listStoreSettings(actor())
    expect(store.revision).toBeNull()
    expect(store.memberships).toMatchObject(storeConfigurationSchema.parse({}).memberships)
    expect(store.tiers).toEqual([])
    expect(store.wordbooks).toEqual([
      {
        wordbookId: large.id,
        name: 'A 付费大词本',
        tierId: null,
        hasRelease: true,
        onSale: false,
        availability: 'paid',
      },
      {
        wordbookId: small.id,
        name: 'B 付费小词本',
        tierId: null,
        hasRelease: true,
        onSale: false,
        availability: 'paid',
      },
      {
        wordbookId: unpublished.id,
        name: 'C 付费未发布',
        tierId: null,
        hasRelease: false,
        onSale: false,
        availability: 'paid',
      },
      {
        wordbookId: stagingOnly.id,
        name: 'D 仅预发布环境',
        tierId: null,
        hasRelease: false,
        onSale: false,
        availability: 'paid',
      },
    ])
    expect(await audits()).toHaveLength(0)
  })

  it('suggests fresh membership IDs distinct from all configured and suggested IDs without persisting them', async () => {
    const tier = await createTier({
      ...tierInput,
      scheduledSwitch: {
        item: { productId: 'reserved_next', name: '下个价位', priceFen: 3990 },
        switchAt,
      },
    })
    const before = await listStoreConfiguration(actor())
    const store = await listStoreSettings(actor())
    const suggestions = [
      store.memberships.quarterly.suggestedNextProductId,
      store.memberships.yearly.suggestedNextProductId,
      ...store.tiers.map((entry) => entry.suggestedNextProductId),
    ]
    const configured = [
      membershipProductIds.quarterly,
      membershipProductIds.yearly,
      tier.currentItem.productId,
      'reserved_next',
    ]
    expect(new Set([...suggestions, ...configured]).size).toBe(
      suggestions.length + configured.length,
    )
    for (const id of suggestions) expect(id).toMatch(/^[a-f0-9]{20}$/)
    const refreshed = await listStoreSettings(actor())
    expect(refreshed.memberships.quarterly.suggestedNextProductId).not.toBe(suggestions[0])
    expect(refreshed.memberships.yearly.suggestedNextProductId).not.toBe(suggestions[1])
    const memberships = structuredClone(store.memberships)
    for (const kind of ['quarterly', 'yearly'] as const) {
      memberships[kind].scheduledSwitch = {
        item: {
          ...memberships[kind].currentItem,
          productId: memberships[kind].suggestedNextProductId,
        },
        switchAt,
      }
    }
    await saveMembershipSettings(actor(), memberships, before.revision)
    const saved = await listStoreConfiguration(actor())
    for (const kind of ['quarterly', 'yearly'] as const) {
      expect(saved.value.memberships[kind]).not.toHaveProperty('suggestedNextProductId')
      expect(saved.value.memberships[kind].scheduledSwitch?.item.productId).toBe(
        store.memberships[kind].suggestedNextProductId,
      )
      expect((await listStoreSettings(actor())).memberships[kind].scheduledSwitch).toEqual(
        memberships[kind].scheduledSwitch,
      )
    }
  })

  it('creates tiers with operator IDs, confirms ID changes on listed tiers and rejects duplicates', async () => {
    const tier = await createTier({ ...tierInput, productId: 'wx_registered_29' })
    expect(tier.currentItem.productId).toBe('wx_registered_29')
    await expect(
      createTier({ ...tierInput, name: '另一价位', productId: 'wx_registered_29' }),
    ).rejects.toThrow('道具 ID 不可重复')
    await expect(
      createTier({ ...tierInput, name: '另一价位', productId: membershipProductIds.yearly }),
    ).rejects.toThrow('道具 ID 不可重复')
    await listOffer(tier.id)
    const edit = (productId: string): TierInput => ({
      id: tier.id,
      currentProductId: tier.currentItem.productId,
      productId,
      name: tier.currentItem.name,
      priceFen: tier.currentItem.priceFen,
      scheduledSwitch: null,
    })
    const before = await listStoreSettings(actor())
    await expect(
      savePriceTier(actor(), edit('wx_registered_new'), before.revision),
    ).rejects.toThrow('确认修改已上架商品')
    await savePriceTier(actor(), edit('wx_registered_new'), before.revision, true)
    const after = await listStoreSettings(actor())
    expect(after.tiers.find((entry) => entry.id === tier.id)?.currentItem.productId).toBe(
      'wx_registered_new',
    )
    // A form opened with the old ID is stale once the ID has changed.
    await expect(
      savePriceTier(actor(), edit('wx_registered_other'), after.revision, true),
    ).rejects.toThrow('价位道具已切换')
  })

  it('rejects a scheduled membership ID already used by another configured item', async () => {
    const tier = await createTier()
    const before = await listStoreConfiguration(actor())
    const memberships = structuredClone(before.value.memberships)
    memberships.quarterly.scheduledSwitch = {
      item: { ...memberships.quarterly.currentItem, productId: tier.currentItem.productId },
      switchAt,
    }
    memberships.yearly.scheduledSwitch = {
      item: { ...memberships.yearly.currentItem, productId: 'fresh_yearly' },
      switchAt,
    }
    await expect(saveMembershipSettings(actor(), memberships, before.revision)).rejects.toThrow(
      '道具 ID 不可重复',
    )
    expect(await listStoreConfiguration(actor())).toEqual(before)
  })

  it.each([
    ['creation', 'current', 'current'],
    ['creation', 'current', 'scheduled'],
    ['creation', 'scheduled', 'current'],
    ['creation', 'scheduled', 'scheduled'],
    ['rename', 'current', 'current'],
    ['rename', 'current', 'scheduled'],
    ['rename', 'scheduled', 'current'],
    ['rename', 'scheduled', 'scheduled'],
  ] as const)(
    'rejects %s with a trimmed %s name matching another active tier %s name',
    async (operation, incoming, other) => {
      await createTier({
        ...tierInput,
        name: '已有当前名称',
        scheduledSwitch: {
          item: { productId: 'existing_scheduled', name: '已有计划名称', priceFen: 3990 },
          switchAt,
        },
      })
      const target =
        operation === 'rename' ? await createTier({ ...tierInput, name: '独立价位' }) : undefined
      const input: TierInput = {
        ...tierInput,
        productId: target?.currentItem.productId ?? 'rename_new_tier',
        ...(target ? { id: target.id, currentProductId: target.currentItem.productId } : {}),
        name: '新当前名称',
        scheduledSwitch: {
          item: { productId: 'new_scheduled', name: '新计划名称', priceFen: 4990 },
          switchAt,
        },
      }
      const duplicate = other === 'current' ? '已有当前名称' : '已有计划名称'
      if (incoming === 'current') input.name = ` ${duplicate} `
      else if (input.scheduledSwitch) input.scheduledSwitch.item.name = ` ${duplicate} `
      const before = await listStoreConfiguration(actor())
      const auditSnapshot = await audits()
      await expect(savePriceTier(actor(), input, before.revision)).rejects.toBeInstanceOf(
        SystemParameterError,
      )
      await expect(savePriceTier(actor(), input, before.revision)).rejects.toThrow(
        '道具名称与其他启用价位重复',
      )
      expect(await listStoreConfiguration(actor())).toEqual(before)
      expect(await audits()).toEqual(auditSnapshot)
    },
  )

  it('allows unrelated writes and incremental repair of preexisting duplicate active tier names', async () => {
    const original = await createTier()
    const before = await listStoreConfiguration(actor())
    const duplicates = Array.from({ length: 2 }, (_, index) => ({
      id: randomUUID(),
      active: true,
      listed: false,
      currentItem: { ...original.currentItem, productId: `duplicate_${index}` },
      scheduledSwitch: null,
    }))
    // Generic writes must remain valid for older configurations that already contain duplicates.
    await saveStoreConfiguration(
      actor(),
      {
        ...before.value,
        tiers: [...before.value.tiers, ...duplicates],
      },
      before.revision,
    )
    await listOffer(original.id)
    await assign(large.id, original.id)
    for (const [index, tier] of [original, ...duplicates].entries()) {
      await savePriceTier(
        actor(),
        {
          id: tier.id,
          currentProductId: tier.currentItem.productId,
          productId: tier.currentItem.productId,
          name: `修正价位${index}`,
          priceFen: tier.currentItem.priceFen,
          scheduledSwitch: null,
        },
        (await listStoreSettings(actor())).revision,
        true,
      )
    }
    const saved = await listStoreConfiguration(actor())
    expect(new Set(saved.value.tiers.map((tier) => tier.currentItem.name)).size).toBe(3)
    expect(saved.value.wordbookTiers[large.id]).toBe(original.id)
    expect(saved.value.tiers.find((tier) => tier.id === original.id)?.listed).toBe(true)
  })

  it('allows the same name within one tier and reuses names from inactive tiers', async () => {
    const inactive = await createTier({
      ...tierInput,
      name: '停用当前名称',
      scheduledSwitch: {
        item: { productId: 'inactive_next', name: '停用计划名称', priceFen: 3990 },
        switchAt,
      },
    })
    await deactivatePriceTier(actor(), inactive.id, (await listStoreSettings(actor())).revision)
    const tier = await createTier({
      ...tierInput,
      name: '停用当前名称',
      scheduledSwitch: {
        item: { productId: 'active_next', name: '停用计划名称', priceFen: 3990 },
        switchAt,
      },
    })
    await savePriceTier(
      actor(),
      {
        ...tierInput,
        id: tier.id,
        currentProductId: tier.currentItem.productId,
        productId: tier.currentItem.productId,
        name: '同价位同名',
        scheduledSwitch: {
          item: { productId: 'active_next', name: '同价位同名', priceFen: 4990 },
          switchAt,
        },
      },
      (await listStoreSettings(actor())).revision,
    )
    expect(
      (await listStoreConfiguration(actor())).value.tiers.find((entry) => entry.id === tier.id),
    ).toMatchObject({
      currentItem: { name: '同价位同名' },
      scheduledSwitch: { item: { name: '同价位同名' } },
    })
  })

  it('generates stable tier item IDs and preserves other offers when listing and unlisting', async () => {
    const tier = await createTier()
    expect(tier.id).toMatch(/^[a-f0-9-]{36}$/)
    expect(tier.currentItem.productId).toMatch(/^[A-Za-z0-9_-]{1,20}$/)
    expect(tier.currentItem.productId).not.toBe(tier.id)
    expect(tier.suggestedNextProductId).toMatch(/^[A-Za-z0-9_-]{1,20}$/)
    expect(tier.suggestedNextProductId).not.toBe(tier.currentItem.productId)
    await listOffer('yearly')
    await listOffer(tier.id)
    await listOffer('quarterly')
    await listOffer('yearly', false)
    const store = await listStoreSettings(actor())
    expect(store.memberships.quarterly.listed).toBe(true)
    expect(store.memberships.yearly.listed).toBe(false)
    expect(store.tiers[0]).toMatchObject({
      id: tier.id,
      active: true,
      listed: true,
      currentItem: tier.currentItem,
      scheduledSwitch: null,
    })
  })

  it('assigns one tier to different release sizes and keeps its item and price after a new release', async () => {
    const tier = await createTier()
    await assign(large.id, tier.id)
    await assign(small.id, tier.id)
    await listOffer(tier.id)
    const before = await listStoreConfiguration(actor())
    expect(
      (await listStoreSettings(actor())).wordbooks
        .filter((book) => book.onSale)
        .map((book) => book.wordbookId),
    ).toEqual([large.id, small.id])
    await sql`update wordbook_releases set status='inactive' where wordbook_id=${small.id} and environment='local' and status='active'`
    await publish(small, 200, 2)
    const [counts] = await sql`select count(*)::int as size from wordbook_release_items i
      join wordbook_releases r on r.id=i.release_id where r.wordbook_id=${small.id} and r.environment='local' and r.status='active'`
    expect(counts?.size).toBe(200)
    const after = await listStoreConfiguration(actor())
    expect(after).toEqual(before)
    const store = await listStoreSettings(actor())
    for (const id of [small.id, large.id]) {
      const book = store.wordbooks.find((entry) => entry.wordbookId === id)
      expect(book).toMatchObject({ tierId: tier.id, onSale: true, hasRelease: true })
      const assignedTier = store.tiers.find((entry) => entry.id === book?.tierId)
      expect(assignedTier && effectiveStoreItem(assignedTier, new Date())).toEqual(tier.currentItem)
    }
    await listOffer(tier.id, false)
    expect((await listStoreSettings(actor())).wordbooks.some((book) => book.onSale)).toBe(false)
    expect((await listStoreConfiguration(actor())).value.wordbookTiers).toEqual({
      [large.id]: tier.id,
      [small.id]: tier.id,
    })
  })

  it('allows advance tier assignment but requires a nonempty Active Release in the current environment', async () => {
    const tier = await createTier()
    await assign(unpublished.id, tier.id)
    await assign(stagingOnly.id, tier.id)
    await listOffer(tier.id)
    for (const id of [unpublished.id, stagingOnly.id]) {
      expect(
        (await listStoreSettings(actor())).wordbooks.find((book) => book.wordbookId === id),
      ).toMatchObject({ tierId: tier.id, hasRelease: false, onSale: false })
    }
    await publish(unpublished, 0)
    expect(
      (await listStoreSettings(actor())).wordbooks.find(
        (book) => book.wordbookId === unpublished.id,
      )?.onSale,
    ).toBe(false)
  })

  it('requires confirmation to reprice a listed tier, retaining its generated item ID', async () => {
    const tier = await createTier()
    await listOffer(tier.id)
    const before = await listStoreConfiguration(actor())
    const input = {
      ...tierInput,
      id: tier.id,
      currentProductId: tier.currentItem.productId,
      productId: tier.currentItem.productId,
      name: '单本词本永久解锁·精品',
      priceFen: 3990,
    }
    await expect(savePriceTier(actor(), input, before.revision)).rejects.toThrow(
      '确认修改已上架商品',
    )
    expect(await listStoreConfiguration(actor())).toEqual(before)
    expect(await audits()).toHaveLength(2)
    await savePriceTier(actor(), input, before.revision, true)
    expect((await listStoreSettings(actor())).tiers[0]).toMatchObject({
      listed: true,
      currentItem: { productId: tier.currentItem.productId, name: input.name, priceFen: 3990 },
    })
    expect(await audits()).toHaveLength(3)
  })

  it('requires confirmation for listed membership price or ID changes, rejects stale forms and cannot bypass listing', async () => {
    await listOffer('quarterly')
    const before = await listStoreConfiguration(actor())
    const memberships = structuredClone(before.value.memberships)
    memberships.quarterly.currentItem.priceFen = 7900
    await expect(saveMembershipSettings(actor(), memberships, before.revision)).rejects.toThrow(
      '确认修改已上架商品',
    )
    expect(await listStoreConfiguration(actor())).toEqual(before)
    await saveMembershipSettings(actor(), memberships, before.revision, true)
    const next = await listStoreConfiguration(actor())
    expect(next.value.memberships.quarterly).toMatchObject({
      listed: true,
      currentItem: { productId: membershipProductIds.quarterly, priceFen: 7900 },
    })
    const opened = {
      quarterly: membershipProductIds.quarterly,
      yearly: membershipProductIds.yearly,
    }
    memberships.quarterly.currentItem.productId = 'quarter_registered'
    await expect(saveMembershipSettings(actor(), memberships, next.revision)).rejects.toThrow(
      '确认修改已上架商品',
    )
    await expect(
      saveMembershipSettings(actor(), memberships, next.revision, true, {
        ...opened,
        quarterly: 'opened_elsewhere',
      }),
    ).rejects.toThrow('会员道具已切换')
    expect(await listStoreConfiguration(actor())).toEqual(next)
    await saveMembershipSettings(actor(), memberships, next.revision, true, opened)
    const changed = await listStoreConfiguration(actor())
    expect(changed.value.memberships.quarterly.currentItem.productId).toBe('quarter_registered')
    memberships.quarterly.listed = false
    await expect(
      saveMembershipSettings(actor(), memberships, changed.revision, true),
    ).rejects.toThrow('上下架操作')
    expect(await listStoreConfiguration(actor())).toEqual(changed)
    expect(await audits()).toHaveLength(3)
  })

  it('confirms scheduled changes on listed offers and normalizes completed switches for later edits without writing on reads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-01T00:00:00Z'))
    const tier = await createTier()
    await listOffer(tier.id)
    await listOffer('quarterly')
    await listOffer('yearly')
    const baseline = await listStoreConfiguration(actor())
    const memberships = structuredClone(baseline.value.memberships)
    memberships.quarterly.scheduledSwitch = {
      item: { productId: 'quarter_regular', name: '季度会员正式价', priceFen: 9900 },
      switchAt,
    }
    memberships.yearly.scheduledSwitch = {
      item: { productId: 'year_regular', name: '年度会员正式价', priceFen: 29900 },
      switchAt,
    }
    await expect(saveMembershipSettings(actor(), memberships, baseline.revision)).rejects.toThrow(
      '确认修改已上架商品',
    )
    await saveMembershipSettings(actor(), memberships, baseline.revision, true)
    const nextItem = { productId: 'tier_regular', name: '单本词本永久解锁·新版', priceFen: 3990 }
    const input = {
      ...tierInput,
      id: tier.id,
      currentProductId: tier.currentItem.productId,
      productId: tier.currentItem.productId,
      scheduledSwitch: { item: nextItem, switchAt },
    }
    const { revision } = await listStoreConfiguration(actor())
    await expect(savePriceTier(actor(), input, revision)).rejects.toThrow('确认修改已上架商品')
    await savePriceTier(actor(), input, revision, true)
    const persisted = await listStoreConfiguration(actor())
    const auditCount = (await audits()).length
    for (const offset of [-1, 0, 1]) {
      vi.setSystemTime(new Date(Date.parse(switchAt) + offset))
      const settings = await listStoreSettings(actor())
      for (const kind of ['quarterly', 'yearly'] as const) {
        expect(settings.memberships[kind]).toMatchObject(
          offset < 0
            ? memberships[kind]
            : {
                ...memberships[kind],
                currentItem: memberships[kind].scheduledSwitch?.item,
                scheduledSwitch: null,
              },
        )
      }
      expect(settings.tiers[0]).toMatchObject({
        currentItem: offset < 0 ? tier.currentItem : nextItem,
        scheduledSwitch: offset < 0 ? { item: nextItem, switchAt } : null,
      })
      expect(await listStoreConfiguration(actor())).toEqual(persisted)
      expect(await audits()).toHaveLength(auditCount)
    }
    const settings = await listStoreSettings(actor())
    await saveMembershipSettings(actor(), settings.memberships, settings.revision)
    const currentTier = settings.tiers.find((entry) => entry.id === tier.id)
    if (!currentTier) throw new Error('Test tier missing after switch')
    expect(currentTier.currentItem).toEqual(nextItem)
    await savePriceTier(
      actor(),
      {
        id: tier.id,
        currentProductId: currentTier.currentItem.productId,
        productId: currentTier.currentItem.productId,
        name: nextItem.name,
        priceFen: nextItem.priceFen,
        scheduledSwitch: null,
      },
      (await listStoreSettings(actor())).revision,
    )
    const normalized = await listStoreConfiguration(actor())
    expect(normalized.value.memberships.quarterly.currentItem.productId).toBe('quarter_regular')
    expect(normalized.value.tiers[0]).toMatchObject({
      currentItem: nextItem,
      scheduledSwitch: null,
      listed: true,
    })
  })

  it('rejects an edit opened before a scheduled item switch even when the revision is unchanged, then accepts a fresh edit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.parse(switchAt) - 1))
    const nextItem = {
      productId: 'tier_after_deadline',
      name: '单本词本永久解锁·新版',
      priceFen: 4990,
    }
    const tier = await createTier({ ...tierInput, scheduledSwitch: { item: nextItem, switchAt } })
    await listOffer(tier.id)
    const opening = await listStoreSettings(actor())
    const openingTier = opening.tiers.find((entry) => entry.id === tier.id)
    if (!openingTier) throw new Error('Test tier missing at opening')
    expect(openingTier.currentItem).toEqual(tier.currentItem)
    const staleInput: TierInput = {
      id: openingTier.id,
      currentProductId: openingTier.currentItem.productId,
      productId: openingTier.currentItem.productId,
      name: openingTier.currentItem.name,
      priceFen: openingTier.currentItem.priceFen,
      scheduledSwitch: null,
    }
    const persisted = await listStoreConfiguration(actor())
    const auditSnapshot = await audits()

    vi.setSystemTime(new Date(Date.parse(switchAt) + 1))
    await expect(savePriceTier(actor(), staleInput, opening.revision, true)).rejects.toThrow(
      '价位道具已切换，请重新打开编辑',
    )
    expect(await listStoreConfiguration(actor())).toEqual(persisted)
    expect(await audits()).toEqual(auditSnapshot)
    const fresh = await listStoreSettings(actor())
    expect(fresh.revision).toBe(opening.revision)
    const freshTier = fresh.tiers.find((entry) => entry.id === tier.id)
    if (!freshTier) throw new Error('Test tier missing after switch')
    expect(freshTier).toMatchObject({ currentItem: nextItem, scheduledSwitch: null, listed: true })
    expect(effectiveStoreItem(freshTier, new Date())).toEqual(nextItem)

    await savePriceTier(
      actor(),
      {
        id: freshTier.id,
        currentProductId: freshTier.currentItem.productId,
        productId: freshTier.currentItem.productId,
        name: freshTier.currentItem.name,
        priceFen: freshTier.currentItem.priceFen + 100,
        scheduledSwitch: null,
      },
      fresh.revision,
      true,
    )
    const saved = await listStoreConfiguration(actor())
    expect(saved.revision).not.toBe(opening.revision)
    expect(saved.value.tiers[0]).toMatchObject({
      currentItem: { ...nextItem, priceFen: nextItem.priceFen + 100 },
      scheduledSwitch: null,
      listed: true,
    })
    expect(await audits()).toHaveLength(auditSnapshot.length + 1)
  })

  it.each(['free', 'archived'] as const)(
    'prunes a legacy %s assignment when deactivating its tier',
    async (change) => {
      const tier = await createTier()
      await assign(large.id, tier.id)
      await listOffer(tier.id)
      expect(
        (await listStoreSettings(actor())).wordbooks.find((book) => book.wordbookId === large.id)
          ?.onSale,
      ).toBe(true)
      await sql`update wordbooks set access_tier=${change === 'free' ? 'free' : 'paid'}, archived_at=${change === 'archived' ? new Date().toISOString() : null} where id=${large.id}`
      try {
        let store = await listStoreSettings(actor())
        expect(store.wordbooks.find((book) => book.wordbookId === large.id)).toMatchObject({
          availability: change,
          tierId: tier.id,
          hasRelease: true,
          onSale: false,
        })
        const previousRevision = store.revision
        await deactivatePriceTier(actor(), tier.id, store.revision)
        expect(
          (await listStoreConfiguration(actor())).value.wordbookTiers[large.id],
        ).toBeUndefined()
        expect((await listStoreConfiguration(actor())).revision).not.toBe(previousRevision)
        store = await listStoreSettings(actor())
        expect(store.tiers[0]).toMatchObject({ id: tier.id, active: false, listed: false })
        await expect(setStoreOfferListed(actor(), tier.id, true, store.revision)).rejects.toThrow(
          '价位不存在或已停用',
        )
        await expect(
          savePriceTier(
            actor(),
            {
              ...tierInput,
              id: tier.id,
              currentProductId: tier.currentItem.productId,
              productId: tier.currentItem.productId,
            },
            store.revision,
          ),
        ).rejects.toThrow('价位不存在或已停用')
        await expect(assignTier(actor(), small.id, tier.id, store.revision)).rejects.toThrow(
          '价位不存在或已停用',
        )
        expect(await audits()).toHaveLength(4)
      } finally {
        await sql`update wordbooks set access_tier='paid', archived_at=null where id=${large.id}`
      }
    },
  )

  it('rejects deactivation while an available book uses the tier, then clears only that assignment', async () => {
    const tier = await createTier()
    const other = await createTier({ ...tierInput, name: '单本词本永久解锁·精品', priceFen: 4990 })
    await assign(large.id, tier.id)
    await assign(small.id, other.id)
    await expect(
      deactivatePriceTier(actor(), tier.id, (await listStoreSettings(actor())).revision),
    ).rejects.toThrow('仍有词本使用')
    await assign(large.id, null)
    await deactivatePriceTier(actor(), tier.id, (await listStoreSettings(actor())).revision)
    expect((await listStoreConfiguration(actor())).value.wordbookTiers).toEqual({
      [small.id]: other.id,
    })
  })

  it('only prunes legacy assignments for the deactivated tier, atomically with its audit and revision', async () => {
    const tier = await createTier()
    const other = await createTier({ ...tierInput, name: '保留价位' })
    const freeBook = await makeBook('遗留免费指定', 'paid', null)
    const archivedBook = await makeBook('遗留归档指定', 'paid', null)
    await assign(freeBook.id, tier.id)
    await assign(archivedBook.id, tier.id)
    await assign(small.id, other.id)
    const stale = (await listStoreConfiguration(actor())).revision
    await listOffer(tier.id)
    await sql`update wordbooks set access_tier='free' where id=${freeBook.id}`
    await sql`update wordbooks set archived_at=now() where id=${archivedBook.id}`
    const before = await listStoreConfiguration(actor())
    const auditsBefore = await audits()
    await expect(deactivatePriceTier(actor(), tier.id, stale)).rejects.toThrow('参数已被更新')
    expect(await listStoreConfiguration(actor())).toEqual(before)
    expect(await audits()).toEqual(auditsBefore)
    await deactivatePriceTier(actor(), tier.id, before.revision)
    const after = await listStoreConfiguration(actor())
    expect(after.value.wordbookTiers).toEqual({ [small.id]: other.id })
    expect(after.value.tiers.find((entry) => entry.id === tier.id)).toMatchObject({
      active: false,
      listed: false,
    })
    expect(after.revision).not.toBe(before.revision)
    const entries = await audits()
    expect(entries).toHaveLength(auditsBefore.length + 1)
    expect(entries).toContainEqual(
      expect.objectContaining({
        action: 'systemParameter.save',
        metadata: { value: after.value, revision: after.revision },
      }),
    )
  })

  it('loads legacy database snapshots without exposing obsolete word-count prices or hash-derived listings', async () => {
    const legacy = {
      quarterlyPriceFen: 7900,
      yearlyPriceFen: 23900,
      wordbookThreshold: 300,
      wordbookSmallPriceFen: 100,
      wordbookLargePriceFen: 200,
      enabledItemIds: [membershipProductIds.yearly, wordbookProductId('old-book')],
    }
    await sql`insert into system_parameter_overrides(key,value,revision) values ('store.virtual_payment',${JSON.stringify(legacy)}::jsonb,17)`
    const settings = await listStoreSettings(actor())
    expect(settings.revision).toBe(17)
    expect(settings.memberships.quarterly).toMatchObject({
      currentItem: { priceFen: 7900 },
      listed: false,
    })
    expect(settings.memberships.yearly).toMatchObject({
      currentItem: { priceFen: 23900 },
      listed: true,
    })
    expect(settings.tiers).toEqual([])
    expect(settings.wordbooks.every((book) => book.tierId === null && !book.onSale)).toBe(true)
    for (const book of settings.wordbooks) expect(book).not.toHaveProperty('priceFen')
    expect((await listStoreConfiguration(actor())).value).toEqual({
      memberships: {
        quarterly: expect.objectContaining({
          currentItem: settings.memberships.quarterly.currentItem,
        }),
        yearly: expect.objectContaining({ currentItem: settings.memberships.yearly.currentItem }),
      },
      tiers: [],
      wordbookTiers: {},
    })
    expect(await audits()).toHaveLength(0)
    await listOffer('quarterly')
    const [row] =
      await sql`select value from system_parameter_overrides where key='store.virtual_payment'`
    expect(Object.keys(row?.value).sort()).toEqual(['memberships', 'tiers', 'wordbookTiers'])
  })

  it('rejects stale revisions for every mutator and audits successful price, assignment, listing and deactivation changes only', async () => {
    const tier = await createTier()
    const stale = (await listStoreSettings(actor())).revision
    await listOffer('quarterly')
    const baseline = await listStoreConfiguration(actor())
    const staleWrites = [
      () => saveMembershipSettings(actor(), baseline.value.memberships, stale),
      () =>
        savePriceTier(
          actor(),
          {
            ...tierInput,
            id: tier.id,
            currentProductId: tier.currentItem.productId,
            productId: tier.currentItem.productId,
            priceFen: 3990,
          },
          stale,
        ),
      () => setStoreOfferListed(actor(), tier.id, true, stale),
      () => deactivatePriceTier(actor(), tier.id, stale),
      () =>
        savePriceTier(
          actor(),
          { ...tierInput, productId: 'stale_new_tier', name: '新建未重名价位' },
          null,
        ),
    ]
    for (const write of staleWrites) {
      await expect(write()).rejects.toThrow('参数已被更新')
      expect(await listStoreConfiguration(actor())).toEqual(baseline)
    }
    await expect(assignTier(actor(), large.id, tier.id, stale)).rejects.toThrow('商品配置已更新')
    expect(await listStoreConfiguration(actor())).toEqual(baseline)
    await assign(large.id, tier.id)
    await listOffer(tier.id)
    await assign(large.id, null)
    await deactivatePriceTier(actor(), tier.id, (await listStoreSettings(actor())).revision)
    const entries = await audits()
    expect(entries).toHaveLength(6)
    for (const entry of entries)
      expect(entry).toMatchObject({
        action: 'systemParameter.save',
        target_type: 'systemParameter',
        target_id: 'store.virtual_payment',
        metadata: {
          value: expect.objectContaining({
            memberships: expect.any(Object),
            tiers: expect.any(Array),
            wordbookTiers: expect.any(Object),
          }),
          revision: expect.any(Number),
        },
      })
    const final = await listStoreConfiguration(actor())
    expect(entries).toContainEqual(
      expect.objectContaining({ metadata: { revision: final.revision, value: final.value } }),
    )
  })

  it('rejects invalid targets, nonfuture switches and unauthorized roles without writes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(switchAt))
    const tier = await createTier()
    const baseline = await listStoreConfiguration(actor())
    for (const bookId of [archived.id]) {
      await expect(assignTier(actor(), bookId, tier.id, baseline.revision)).rejects.toThrow(
        '付费词本不存在或已归档',
      )
    }
    await expect(assignTier(actor(), large.id, randomUUID(), baseline.revision)).rejects.toThrow(
      '价位不存在或已停用',
    )
    await expect(
      setStoreOfferListed(actor(), randomUUID(), true, baseline.revision),
    ).rejects.toThrow('价位不存在或已停用')
    for (const offset of [-1, 0]) {
      const scheduledSwitch = {
        item: { productId: 'next_tier', name: '新价位', priceFen: 3990 },
        switchAt: new Date(Date.parse(switchAt) + offset).toISOString(),
      }
      await expect(
        savePriceTier(
          actor(),
          {
            ...tierInput,
            id: tier.id,
            currentProductId: tier.currentItem.productId,
            productId: tier.currentItem.productId,
            scheduledSwitch,
          },
          baseline.revision,
        ),
      ).rejects.toThrow('未来的切换时间')
      const memberships = structuredClone(baseline.value.memberships)
      memberships.quarterly.scheduledSwitch = scheduledSwitch
      await expect(saveMembershipSettings(actor(), memberships, baseline.revision)).rejects.toThrow(
        '未来的切换时间',
      )
    }
    for (const role of ['editor', 'publisher'] as const) {
      const unauthorized = { ...actor(), role }
      const calls = [
        () => listStoreSettings(unauthorized),
        () => saveMembershipSettings(unauthorized, baseline.value.memberships, baseline.revision),
        () =>
          savePriceTier(
            unauthorized,
            { ...tierInput, productId: 'unauthorized_tier' },
            baseline.revision,
          ),
        () => setStoreOfferListed(unauthorized, tier.id, true, baseline.revision),
        () => assignTier(unauthorized, large.id, tier.id, baseline.revision),
        () => deactivatePriceTier(unauthorized, tier.id, baseline.revision),
      ]
      for (const call of calls) await expect(call()).rejects.toThrow('无权')
    }
    expect(await listStoreConfiguration(actor())).toEqual(baseline)
    expect(await audits()).toHaveLength(1)
  })
})

describe('wordbook editor pricing and lifecycle cleanup', () => {
  const metadata = { name: '编辑后的词本', titleEn: 'Edited Wordbook', description: '' }
  const service = () => createWordbookEntitlementService()

  it('makes a free book paid at its selected tier in one transaction, then clears it on a free edit', async () => {
    const book = await makeBook('编辑定价', 'free', 1)
    const tier = await createTier()
    await listOffer(tier.id)
    await updateWordbook(book.id, metadata, actor(), {
      tier: 'paid',
      pricing: { tierId: tier.id, revision: (await listStoreConfiguration(actor())).revision },
    })
    expect(
      (await listStoreSettings(actor())).wordbooks.find((entry) => entry.wordbookId === book.id),
    ).toMatchObject({ tierId: tier.id, onSale: true })
    await updateWordbook(book.id, metadata, actor(), { tier: 'free' })
    expect((await listStoreConfiguration(actor())).value.wordbookTiers[book.id]).toBeUndefined()
    await service().setWordbookAccessTier(actor(), book.id, 'paid')
    expect((await listStoreConfiguration(actor())).value.wordbookTiers[book.id]).toBeUndefined()
    expect(
      (await audits()).filter((entry) => entry.action === 'systemParameter.save'),
    ).toHaveLength(4)
  })

  it.each(['conflict', 'invalid'] as const)(
    'rolls back an editor %s and keeps the previous sale and assignments intact',
    async (failure) => {
      const book = await makeBook('失败安全', 'paid', 1)
      const tier = await createTier()
      const other = await createTier({ ...tierInput, name: '另一个价位', priceFen: 3990 })
      await assign(book.id, tier.id)
      await assign(small.id, tier.id)
      await listOffer(tier.id)
      const snapshot = await listStoreConfiguration(actor())
      if (failure === 'conflict') await listOffer('quarterly')
      const before = await listStoreConfiguration(actor())
      const auditBefore = await audits()
      await expect(
        updateWordbook(book.id, metadata, actor(), {
          tier: 'paid',
          pricing: {
            tierId: failure === 'invalid' ? randomUUID() : other.id,
            revision: snapshot.revision,
          },
        }),
      ).rejects.toThrow(failure === 'conflict' ? '商品配置已更新' : '价位不存在或已停用')
      const saved = await listStoreConfiguration(actor())
      expect(saved).toEqual(before)
      expect(await audits()).toEqual(auditBefore)
      const [unchanged] = await sql`select name,access_tier from wordbooks where id=${book.id}`
      expect(unchanged).toMatchObject({ name: '失败安全', access_tier: 'paid' })
      expect(
        (await listStoreSettings(actor())).wordbooks.find((entry) => entry.wordbookId === book.id)
          ?.onSale,
      ).toBe(true)
    },
  )

  it('saves a description with an unchanged tier despite a stale store revision without store writes', async () => {
    const book = await makeBook('仅修改描述', 'paid', 1)
    const tier = await createTier()
    await assign(book.id, tier.id)
    await listOffer(tier.id)
    const opening = await listStoreConfiguration(actor())
    await listOffer('quarterly')
    const before = await listStoreConfiguration(actor())
    const auditsBefore = await audits()
    await updateWordbook(book.id, { ...metadata, description: '更新描述' }, actor(), {
      tier: 'paid',
      pricing: { tierId: tier.id, revision: opening.revision },
    })
    expect(await listStoreConfiguration(actor())).toEqual(before)
    const auditsAfter = await audits()
    expect(auditsAfter.filter((entry) => entry.action === 'systemParameter.save')).toEqual(
      auditsBefore.filter((entry) => entry.action === 'systemParameter.save'),
    )
    expect((await getWordbookStoreDetails(actor(), book.id)).reason).toBeNull()
    const [row] = await sql`select description from wordbooks where id=${book.id}`
    expect(row?.description).toBe('更新描述')
  })

  it('rolls back a free-to-paid edit with an invalid tier, including metadata and access', async () => {
    const book = await makeBook('免费词本保留', 'free', 1)
    await createTier()
    const before = await listStoreConfiguration(actor())
    const auditsBefore = await audits()
    await expect(
      updateWordbook(book.id, metadata, actor(), {
        tier: 'paid',
        pricing: { tierId: randomUUID(), revision: before.revision },
      }),
    ).rejects.toThrow('价位不存在或已停用')
    expect(await listStoreConfiguration(actor())).toEqual(before)
    expect(await audits()).toEqual(auditsBefore)
    const [row] = await sql`select name,access_tier from wordbooks where id=${book.id}`
    expect(row).toMatchObject({ name: '免费词本保留', access_tier: 'free' })
  })

  it('rolls back metadata and access when the pricing audit fails', async () => {
    const book = await makeBook('事务回滚', 'free', 1)
    const tier = await createTier()
    const snapshot = await listStoreConfiguration(actor())
    const original = audit.appendAuditLog
    vi.spyOn(audit, 'appendAuditLog').mockImplementation(async (actor, event, handle) => {
      if (event.action === 'systemParameter.save') throw new Error('Injected store audit failure')
      return original(actor, event, handle)
    })
    await expect(
      updateWordbook(book.id, metadata, actor(), {
        tier: 'paid',
        pricing: { tierId: tier.id, revision: snapshot.revision },
      }),
    ).rejects.toThrow('Injected store audit failure')
    const [row] = await sql`select name,access_tier from wordbooks where id=${book.id}`
    expect(row).toMatchObject({ name: '事务回滚', access_tier: 'free' })
    expect(await listStoreConfiguration(actor())).toEqual(snapshot)
    expect((await audits()).some((entry) => entry.action === 'wordbook.updated')).toBe(false)
  })

  it.each(['archive', 'free'] as const)(
    'atomically clears single and bulk %s assignments without store permission, and never restores them',
    async (change) => {
      const first = await makeBook('清理一', 'paid', null)
      const second = await makeBook('清理二', 'paid', null)
      const third = await makeBook('保留', 'paid', null)
      const tier = await createTier()
      for (const book of [first, second, third]) await assign(book.id, tier.id)
      const snapshot = await listStoreConfiguration(actor())
      const original = roles.hasAdminPermission
      const permission = vi
        .spyOn(roles, 'hasAdminPermission')
        .mockImplementation((role, permissions) =>
          permissions.rewardRule ? false : original(role, permissions),
        )
      if (change === 'archive') {
        await setWordbookArchived(first.id, true, actor())
        await setWordbooksArchived([first.id, second.id], true, actor())
        await setWordbooksArchived([first.id, second.id], false, actor())
      } else {
        await service().setWordbookAccessTier(actor(), first.id, 'free')
        await service().setWordbooksAccessTier(actor(), [first.id, second.id], 'free')
        await service().setWordbooksAccessTier(actor(), [first.id, second.id], 'paid')
      }
      permission.mockRestore()
      const saved = await listStoreConfiguration(actor())
      expect(saved.value.wordbookTiers).toEqual({ [third.id]: tier.id })
      expect(saved.revision).not.toBe(snapshot.revision)
      expect(
        (await audits()).filter((entry) => entry.action === 'systemParameter.save'),
      ).toHaveLength(6)
    },
  )

  it.each(['archive', 'free'] as const)(
    'rolls back every book and assignment if %s cleanup audit fails',
    async (change) => {
      const books = [await makeBook('回滚一', 'paid', null), await makeBook('回滚二', 'paid', null)]
      const tier = await createTier()
      for (const book of books) await assign(book.id, tier.id)
      const snapshot = await listStoreConfiguration(actor())
      const original = audit.appendAuditLog
      vi.spyOn(audit, 'appendAuditLog').mockImplementation(async (actor, event, handle) => {
        if (event.action === 'systemParameter.save')
          throw new Error('Injected cleanup audit failure')
        return original(actor, event, handle)
      })
      const ids = books.map((book) => book.id)
      await expect(
        change === 'archive'
          ? setWordbooksArchived(ids, true, actor())
          : service().setWordbooksAccessTier(actor(), ids, 'free'),
      ).rejects.toThrow('Injected cleanup audit failure')
      expect(await listStoreConfiguration(actor())).toEqual(snapshot)
      const rows = await sql`select access_tier,archived_at from wordbooks where id in ${sql(ids)}`
      expect(rows).toHaveLength(2)
      for (const row of rows) expect(row).toMatchObject({ access_tier: 'paid', archived_at: null })
    },
  )

  it('hides tier options from content readers and rejects forged tier writes even with access permission', async () => {
    const tier = await createTier()
    const snapshot = await listStoreConfiguration(actor())
    const original = roles.hasAdminPermission
    const permission = vi
      .spyOn(roles, 'hasAdminPermission')
      .mockImplementation((role, permissions) =>
        permissions.rewardRule ? false : original(role, permissions),
      )
    const view = await getWordbookStoreDetails(actor(), large.id)
    expect(view.editor).toBeUndefined()
    await expect(
      service().setWordbookAccessTier(actor(), large.id, 'paid', {
        tierId: tier.id,
        revision: snapshot.revision,
      }),
    ).rejects.toThrow('无权')
    permission.mockRestore()
    expect(await listStoreConfiguration(actor())).toEqual(snapshot)
  })

  it('accepts an unassigned paid edit against the initial null revision', async () => {
    const book = await makeBook('初始配置', 'free', 1)
    await updateWordbook(book.id, metadata, actor(), {
      tier: 'paid',
      pricing: { tierId: null, revision: null },
    })
    const saved = await listStoreConfiguration(actor())
    expect(saved.revision).toBeNull()
    expect(saved.value.wordbookTiers).toEqual({})
    expect((await getWordbookStoreDetails(actor(), book.id)).reason).toBe('未指定价位')
  })

  it('rolls back a tier change with a malformed revision and preserves the previous sale', async () => {
    const book = await makeBook('无效版本', 'paid', 1)
    const tier = await createTier()
    await assign(book.id, tier.id)
    await listOffer(tier.id)
    const before = await listStoreConfiguration(actor())
    const auditBefore = await audits()
    await expect(
      updateWordbook(book.id, metadata, actor(), {
        tier: 'paid',
        pricing: { tierId: null, revision: Number.NaN },
      }),
    ).rejects.toThrow('商品配置已更新')
    expect(await listStoreConfiguration(actor())).toEqual(before)
    expect(await audits()).toEqual(auditBefore)
    expect((await getWordbookStoreDetails(actor(), book.id)).reason).toBeNull()
    const [row] = await sql`select name from wordbooks where id=${book.id}`
    expect(row?.name).toBe('无效版本')
  })

  it('serializes assignment with archive so a concurrent assignment cannot survive archiving', async () => {
    const book = await makeBook('并发归档', 'paid', null)
    const tier = await createTier()
    await assign(book.id, tier.id)
    const revision = (await listStoreConfiguration(actor())).revision
    const [, archived] = await Promise.allSettled([
      assignTier(actor(), book.id, tier.id, revision),
      setWordbookArchived(book.id, true, actor()),
    ])
    expect(archived.status).toBe('fulfilled')
    expect((await listStoreConfiguration(actor())).value.wordbookTiers[book.id]).toBeUndefined()
    const [row] = await sql`select archived_at from wordbooks where id=${book.id}`
    expect(row?.archived_at).not.toBeNull()
  })

  it('reports every not-on-sale reason and effective tier price to content readers', async () => {
    const book = await makeBook('销售状态', 'paid', null)
    const tier = await createTier()
    expect((await getWordbookStoreDetails(actor(), book.id)).reason).toBe('无 Active Release')
    await publish(book, 1)
    expect((await getWordbookStoreDetails(actor(), book.id)).reason).toBe('未指定价位')
    await assign(book.id, tier.id)
    expect(await getWordbookStoreDetails(actor(), book.id)).toMatchObject({
      reason: '价位未上架',
      item: tier.currentItem,
    })
    await listOffer(tier.id)
    expect(await getWordbookStoreDetails({ ...actor(), role: 'editor' }, book.id)).toMatchObject({
      reason: null,
      item: tier.currentItem,
      editor: undefined,
    })
  })
})
