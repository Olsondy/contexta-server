import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deactivatePriceTierAction,
  resetAccentVoicesAction,
  resetStorageRoutingAction,
  saveAccentVoicesAction,
  saveMembershipSettingsAction,
  savePriceTierAction,
  saveStorageRoutingAction,
  setStoreOfferListedAction,
} from '@/app/dashboard/(protected)/settings/parameters/system-actions'

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  saveAccentVoices: vi.fn(),
  resetAccentVoices: vi.fn(),
  save: vi.fn(),
  reset: vi.fn(),
  revalidate: vi.fn(),
  saveMemberships: vi.fn(),
  saveTier: vi.fn(),
  deactivate: vi.fn(),
  setListed: vi.fn(),
}))
vi.mock('@/modules/purchases/store-settings', () => ({
  saveMembershipSettings: mocks.saveMemberships,
  savePriceTier: mocks.saveTier,
  setStoreOfferListed: mocks.setListed,
  deactivatePriceTier: mocks.deactivate,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.authorize }))
vi.mock('@/modules/system-parameters/service', () => ({
  SystemParameterError: class SystemParameterError extends Error {},
  saveStorageRouting: mocks.save,
  saveAccentVoices: mocks.saveAccentVoices,
  resetAccentVoices: mocks.resetAccentVoices,
  resetStorageRouting: mocks.reset,
  saveAvatarUploadLimit: vi.fn(),
  resetAvatarUploadLimit: vi.fn(),
}))

function form(values: Record<string, string | undefined> = {}) {
  const data = new FormData()
  for (const [key, value] of Object.entries({
    revision: '',
    defaultBackend: 's3',
    ...values,
  })) {
    if (value !== undefined) data.set(key, value)
  }
  return data
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.authorize.mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } })
})

describe('storage routing parameter actions', () => {
  it('passes selected backends to the service without discarding S3 overrides', async () => {
    expect(
      await saveStorageRoutingAction(
        {},
        form({ defaultBackend: 'local', content: 'local', learner_avatar: 's3', revision: '19' }),
      ),
    ).toEqual({ success: '资源存储映射已保存' })
    expect(mocks.authorize).toHaveBeenCalledWith({ rewardRule: ['write'] })
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: 'admin-1', role: 'admin' }),
      { defaultBackend: 'local', overrides: { content: 'local', learner_avatar: 's3' } },
      19,
    )
    expect(mocks.revalidate).toHaveBeenCalledWith('/dashboard/settings/parameters')
  })

  it('accepts an empty override set and deletes existing configuration by revision', async () => {
    await saveStorageRoutingAction({}, form({ defaultBackend: 's3' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.any(Object),
      { defaultBackend: 's3', overrides: {} },
      null,
    )
    expect(await resetStorageRoutingAction(19, {}, form())).toEqual({
      success: '资源存储已恢复环境默认值',
    })
    expect(mocks.reset).toHaveBeenCalledWith(expect.any(Object), 19)
  })

  it.each([
    { unknown: 's3' },
    { defaultBackend: 'disk' },
    { defaultBackend: undefined },
    { content: 'disk' },
    { content: '' },
    { revision: '0' },
    { revision: '1.5' },
    { revision: 'stale' },
  ])('rejects malformed form values: %j', async (values) => {
    expect(await saveStorageRoutingAction({}, form(values))).toHaveProperty('error')
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it('accepts only content without sending the default purposes', async () => {
    await saveStorageRoutingAction({}, form({ defaultBackend: 's3', content: 'local' }))
    expect(mocks.save).toHaveBeenCalledWith(
      expect.any(Object),
      { defaultBackend: 's3', overrides: { content: 'local' } },
      null,
    )
  })

  it('accepts preset-avatar storage as a purpose override', async () => {
    expect(
      await saveStorageRoutingAction({}, form({ defaultBackend: 'local', avatar_preset: 's3' })),
    ).toEqual({
      success: '资源存储映射已保存',
    })
    expect(mocks.save).toHaveBeenCalledWith(
      expect.any(Object),
      { defaultBackend: 'local', overrides: { avatar_preset: 's3' } },
      null,
    )
  })

  it('rejects repeated purposes', async () => {
    const duplicate = form({ defaultBackend: 's3', content: 'local' })
    duplicate.append('content', 's3')
    expect(await saveStorageRoutingAction({}, duplicate)).toHaveProperty('error')
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('rejects repeated default backends without partially saving the configuration', async () => {
    const duplicate = form()
    duplicate.append('defaultBackend', 'local')
    expect(await saveStorageRoutingAction({}, duplicate)).toHaveProperty('error')
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('returns version conflicts to the form and does not refresh', async () => {
    const { SystemParameterError } = await import('@/modules/system-parameters/service')
    mocks.save.mockRejectedValue(new SystemParameterError('参数已被更新，请刷新页面后重试'))
    expect(await saveStorageRoutingAction({}, form({ defaultBackend: 's3' }))).toEqual({
      error: '参数已被更新，请刷新页面后重试',
    })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })
})

const tierId = '71bc903a-154b-4909-8f83-d8815b127725'

function storeForm(values: Record<string, string | undefined>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(values)) if (value !== undefined) data.set(key, value)
  return data
}

function memberships(values: Record<string, string | undefined> = {}) {
  return storeForm({
    revision: '7',
    confirmed: 'false',
    scheduleEnabled: 'false',
    quarterlyProductId: 'membership_quarter',
    quarterlyOpenedProductId: 'membership_quarter',
    quarterlyName: '季度会员',
    quarterlyPrice: '69',
    quarterlyListed: 'true',
    yearlyProductId: 'membership_year',
    yearlyOpenedProductId: 'membership_year',
    yearlyName: '年度会员',
    yearlyPrice: '199',
    yearlyListed: 'false',
    ...values,
  })
}

function tier(values: Record<string, string | undefined> = {}) {
  return storeForm({
    revision: '7',
    confirmed: 'false',
    id: '',
    currentProductId: '',
    productId: 'tier_item',
    name: '单本词本永久解锁',
    price: '0.29',
    scheduleEnabled: 'false',
    ...values,
  })
}

const nextMemberships = {
  scheduleEnabled: 'true',
  switchAt: '2099-03-14T10:30:00',
  quarterlyNextProductId: 'membership_qtr_reg',
  quarterlyNextName: '季度会员正式价',
  quarterlyNextPrice: '99',
  yearlyNextProductId: 'membership_year_reg',
  yearlyNextName: '年度会员正式价',
  yearlyNextPrice: '299',
}

const nextTier = {
  scheduleEnabled: 'true',
  nextProductId: 'next_item',
  nextName: '单本词本永久解锁二档',
  nextPrice: '39.9',
  switchAt: '2099-03-14T10:30:00+08:00',
}

describe('membership settings action', () => {
  it('converts yuan to fen and preserves immutable IDs and listing for service validation', async () => {
    expect(await saveMembershipSettingsAction({}, memberships())).toEqual({
      success: '会员商品已保存',
    })
    expect(mocks.saveMemberships).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: 'admin-1', role: 'admin' }),
      {
        quarterly: {
          currentItem: { productId: 'membership_quarter', name: '季度会员', priceFen: 6900 },
          listed: true,
          scheduledSwitch: null,
        },
        yearly: {
          currentItem: { productId: 'membership_year', name: '年度会员', priceFen: 19900 },
          listed: false,
          scheduledSwitch: null,
        },
      },
      7,
      false,
      { quarterly: 'membership_quarter', yearly: 'membership_year' },
    )
    expect(mocks.authorize).toHaveBeenCalledWith({ rewardRule: ['write'] })
    expect(mocks.revalidate).toHaveBeenCalledWith('/dashboard/settings/parameters')
  })

  it('uses one business-timezone instant for both membership switches', async () => {
    await saveMembershipSettingsAction({}, memberships({ ...nextMemberships, confirmed: 'true' }))
    expect(mocks.saveMemberships).toHaveBeenCalledWith(
      expect.any(Object),
      {
        quarterly: expect.objectContaining({
          scheduledSwitch: {
            item: { productId: 'membership_qtr_reg', name: '季度会员正式价', priceFen: 9900 },
            switchAt: '2099-03-14T02:30:00.000Z',
          },
        }),
        yearly: expect.objectContaining({
          scheduledSwitch: {
            item: { productId: 'membership_year_reg', name: '年度会员正式价', priceFen: 29900 },
            switchAt: '2099-03-14T02:30:00.000Z',
          },
        }),
      },
      7,
      true,
      { quarterly: 'membership_quarter', yearly: 'membership_year' },
    )
  })

  it('accepts editable regular item names and IDs, and a null initial revision', async () => {
    await saveMembershipSettingsAction(
      {},
      memberships({
        ...nextMemberships,
        revision: '',
        quarterlyNextProductId: 'custom_qtr',
        yearlyNextName: '全年会员',
      }),
    )
    expect(mocks.saveMemberships).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        quarterly: expect.objectContaining({
          scheduledSwitch: expect.objectContaining({
            item: expect.objectContaining({ productId: 'custom_qtr' }),
          }),
        }),
        yearly: expect.objectContaining({
          scheduledSwitch: expect.objectContaining({
            item: expect.objectContaining({ name: '全年会员' }),
          }),
        }),
      }),
      null,
      false,
      { quarterly: 'membership_quarter', yearly: 'membership_year' },
    )
  })

  it.each(['19.999', '-1', '1e3', '', '0', '10000.01', 'Infinity', 'NaN'])(
    'rejects invalid price %j',
    async (value) => {
      expect(
        await saveMembershipSettingsAction({}, memberships({ yearlyPrice: value })),
      ).toHaveProperty('error')
      expect(mocks.saveMemberships).not.toHaveBeenCalled()
      expect(mocks.revalidate).not.toHaveBeenCalled()
    },
  )

  it.each([
    { yearlyName: ' ' },
    { quarterlyName: 'a'.repeat(21) },
    { yearlyProductId: 'invalid id' },
    { yearlyListed: 'on' },
    { confirmed: 'yes' },
    { confirmed: undefined },
    { scheduleEnabled: 'on' },
    { revision: undefined },
    { revision: '0' },
    { revision: '1.5' },
    { revision: 'NaN' },
    { revision: '1e3' },
    { revision: ' 7 ' },
    { revision: '9007199254740992' },
    { revision: '-2' },
    { unexpected: 'value' },
    { ...nextMemberships, quarterlyNextName: undefined },
    { ...nextMemberships, switchAt: '2099-02-31T10:30' },
    { ...nextMemberships, switchAt: 'invalid' },
    { ...nextMemberships, switchAt: '' },
    { ...nextMemberships, yearlyNextProductId: 'a'.repeat(21) },
  ])('rejects malformed membership fields: %j', async (values) => {
    expect(await saveMembershipSettingsAction({}, memberships(values))).toHaveProperty('error')
    expect(mocks.saveMemberships).not.toHaveBeenCalled()
  })

  it.each(['revision', 'confirmed', 'quarterlyPrice', 'yearlyProductId', 'scheduleEnabled'])(
    'rejects duplicate %s',
    async (key) => {
      const data = memberships()
      data.append(key, String(data.get(key)))
      expect(await saveMembershipSettingsAction({}, data)).toHaveProperty('error')
      expect(mocks.saveMemberships).not.toHaveBeenCalled()
    },
  )
})

describe('price tier action', () => {
  it('creates a tier without a client-generated current item ID and converts fractional yuan exactly', async () => {
    expect(await savePriceTierAction({}, tier())).toEqual({ success: '价位已保存' })
    expect(mocks.saveTier).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: 'admin-1' }),
      { productId: 'tier_item', name: '单本词本永久解锁', priceFen: 29, scheduledSwitch: null },
      7,
      false,
    )
  })

  it('sends an explicitly confirmed edit and the displayed next ID without regenerating it', async () => {
    await savePriceTierAction(
      {},
      tier({ ...nextTier, id: tierId, currentProductId: 'opening_item', confirmed: 'true' }),
    )
    expect(mocks.saveTier).toHaveBeenCalledWith(
      expect.any(Object),
      {
        id: tierId,
        currentProductId: 'opening_item',
        productId: 'tier_item',
        name: '单本词本永久解锁',
        priceFen: 29,
        scheduledSwitch: {
          item: { productId: 'next_item', name: '单本词本永久解锁二档', priceFen: 3990 },
          switchAt: '2099-03-14T02:30:00.000Z',
        },
      },
      7,
      true,
    )
  })

  it('forwards the opening item token even when the operator removes the scheduled switch', async () => {
    await savePriceTierAction(
      {},
      tier({ id: tierId, currentProductId: 'old_item', scheduleEnabled: 'false' }),
    )
    expect(mocks.saveTier).toHaveBeenCalledWith(
      expect.any(Object),
      {
        id: tierId,
        currentProductId: 'old_item',
        productId: 'tier_item',
        name: '单本词本永久解锁',
        priceFen: 29,
        scheduledSwitch: null,
      },
      7,
      false,
    )
  })

  it.each([undefined, '', 'invalid id', 'a'.repeat(21), '道具', 'item/1'])(
    'rejects missing or invalid edit token %j',
    async (currentProductId) => {
      expect(await savePriceTierAction({}, tier({ id: tierId, currentProductId }))).toHaveProperty(
        'error',
      )
      expect(mocks.saveTier).not.toHaveBeenCalled()
      expect(mocks.revalidate).not.toHaveBeenCalled()
    },
  )

  it('requires an explicitly blank token for creation', async () => {
    expect(await savePriceTierAction({}, tier({ currentProductId: undefined }))).toHaveProperty(
      'error',
    )
    expect(mocks.saveTier).not.toHaveBeenCalled()
  })

  it('rejects repeated edit tokens', async () => {
    const data = tier({ id: tierId, currentProductId: 'old_item' })
    data.append('currentProductId', 'new_item')
    expect(await savePriceTierAction({}, data)).toHaveProperty('error')
    expect(mocks.saveTier).not.toHaveBeenCalled()
  })

  it('returns a clock-driven item switch rejection without refreshing or retrying against the new ID', async () => {
    const { SystemParameterError } = await import('@/modules/system-parameters/service')
    mocks.saveTier.mockRejectedValue(new SystemParameterError('价位道具已切换，请重新打开编辑'))
    expect(
      await savePriceTierAction({}, tier({ id: tierId, currentProductId: 'old_item' })),
    ).toEqual({ error: '价位道具已切换，请重新打开编辑' })
    expect(mocks.saveTier).toHaveBeenCalledTimes(1)
    expect(mocks.saveTier).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ currentProductId: 'old_item' }),
      7,
      false,
    )
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it.each(['0.01', '10000'])('accepts boundary price %s', async (price) => {
    expect(await savePriceTierAction({}, tier({ price }))).toHaveProperty('success')
    expect(mocks.saveTier).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ priceFen: Math.round(Number(price) * 100) }),
      7,
      false,
    )
  })

  it.each([
    { id: 'not-a-uuid' },
    { name: '' },
    { name: 'a'.repeat(21) },
    { price: '0' },
    { price: '10000.01' },
    { ...nextTier, nextPrice: 'NaN' },
    { ...nextTier, nextProductId: '' },
    { ...nextTier, nextProductId: 'invalid id' },
    { ...nextTier, switchAt: '2099-13-01T12:00' },
    { confirmed: '1' },
    { revision: undefined },
    { revision: 'Infinity' },
    { currentProductId: 'spoofed' },
  ])('rejects invalid tier input: %j', async (values) => {
    expect(await savePriceTierAction({}, tier(values))).toHaveProperty('error')
    expect(mocks.saveTier).not.toHaveBeenCalled()
  })

  it('rejects duplicate schedule fields', async () => {
    const data = tier(nextTier)
    data.append('nextProductId', 'other')
    expect(await savePriceTierAction({}, data)).toHaveProperty('error')
    expect(mocks.saveTier).not.toHaveBeenCalled()
  })
})

describe('store listing and deactivation actions', () => {
  it.each(['quarterly', 'yearly', tierId])(
    'passes target %s and listing revision to the service',
    async (target) => {
      for (const listed of [true, false]) {
        expect(await setStoreOfferListedAction(target, listed, 7, {}, new FormData())).toEqual({
          success: listed ? '商品已上架' : '商品已下架',
        })
        expect(mocks.setListed).toHaveBeenLastCalledWith(
          expect.objectContaining({ adminUserId: 'admin-1' }),
          target,
          listed,
          7,
        )
      }
    },
  )

  it('deactivates the selected tier, leaving assignment protection to the service', async () => {
    expect(await deactivatePriceTierAction(tierId, 7, {}, new FormData())).toEqual({
      success: '价位已停用',
    })
    expect(mocks.deactivate).toHaveBeenCalledWith(expect.any(Object), tierId, 7)
  })

  it.each([0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid bound revision %s',
    async (revision) => {
      expect(
        await setStoreOfferListedAction('yearly', true, revision, {}, new FormData()),
      ).toHaveProperty('error')
      expect(await deactivatePriceTierAction(tierId, revision, {}, new FormData())).toHaveProperty(
        'error',
      )
      expect(mocks.setListed).not.toHaveBeenCalled()
      expect(mocks.deactivate).not.toHaveBeenCalled()
    },
  )

  it('rejects invalid bound targets and fields', async () => {
    expect(
      await setStoreOfferListedAction('membership_year', true, 7, {}, new FormData()),
    ).toHaveProperty('error')
    expect(await deactivatePriceTierAction('invalid', 7, {}, new FormData())).toHaveProperty(
      'error',
    )
    expect(
      await setStoreOfferListedAction('yearly', true, 7, {}, storeForm({ revision: '8' })),
    ).toHaveProperty('error')
    expect(mocks.setListed).not.toHaveBeenCalled()
    expect(mocks.deactivate).not.toHaveBeenCalled()
  })
})

const storeOperations = [
  {
    name: 'membership',
    run: () => saveMembershipSettingsAction({}, memberships()),
    service: mocks.saveMemberships,
  },
  { name: 'tier', run: () => savePriceTierAction({}, tier()), service: mocks.saveTier },
  {
    name: 'listing',
    run: () => setStoreOfferListedAction('yearly', true, 7, {}, new FormData()),
    service: mocks.setListed,
  },
  {
    name: 'deactivation',
    run: () => deactivatePriceTierAction(tierId, 7, {}, new FormData()),
    service: mocks.deactivate,
  },
]

describe.each(storeOperations)('store $name action protections', ({ run, service }) => {
  it('returns service validation and revision conflicts without refreshing', async () => {
    const { SystemParameterError } = await import('@/modules/system-parameters/service')
    service.mockRejectedValue(new SystemParameterError('参数已被更新，请刷新页面后重试'))
    expect(await run()).toEqual({ error: '参数已被更新，请刷新页面后重试' })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it('does not expose unexpected service failures', async () => {
    service.mockRejectedValue(new Error('database connection details'))
    expect(await run()).toEqual({ error: '保存失败，请重试' })
    expect(mocks.revalidate).not.toHaveBeenCalled()
  })

  it('stops before the service when authorization fails', async () => {
    mocks.authorize.mockRejectedValue(new Error('Forbidden'))
    await expect(run()).rejects.toThrow('Forbidden')
    expect(service).not.toHaveBeenCalled()
  })
})

describe('accent voice parameter actions', () => {
  it('submits stable voice codes and resets by revision', async () => {
    const data = new FormData()
    data.set('revision', '17')
    data.set('providerCode', 'fish-audio')
    data.set('american', 'voice:reader')
    data.set('british', 'none')
    expect(await saveAccentVoicesAction({}, data)).toEqual({ success: '口音音色已保存' })
    expect(mocks.saveAccentVoices).toHaveBeenCalledWith(
      expect.any(Object),
      {
        american: { providerCode: 'fish-audio', voiceCode: 'reader' },
        british: null,
      },
      17,
    )
    expect(await resetAccentVoicesAction(17, {}, new FormData())).toEqual({
      success: '已恢复默认值',
    })
    expect(mocks.resetAccentVoices).toHaveBeenCalledWith(expect.any(Object), 17)
  })

  it('rejects an unavailable value and repeated fields', async () => {
    const data = new FormData()
    data.set('revision', '')
    data.set('providerCode', 'fish-audio')
    data.set('american', 'unavailable')
    data.set('british', 'none')
    expect(await saveAccentVoicesAction({}, data)).toHaveProperty('error')
    data.append('american', 'none')
    expect(await saveAccentVoicesAction({}, data)).toHaveProperty('error')
    expect(mocks.saveAccentVoices).not.toHaveBeenCalled()
  })
})
