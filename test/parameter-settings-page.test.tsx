import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import BuddySettingsPage from '@/app/dashboard/(protected)/settings/buddies/page'
import ParameterSettingsPage from '@/app/dashboard/(protected)/settings/parameters/page'
import RewardSettingsPage from '@/app/dashboard/(protected)/settings/rewards/page'
import { SystemParameterSettings } from '@/components/system-parameter-settings'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  rules: vi.fn(),
  progression: vi.fn(),
  buddies: vi.fn(),
  badges: vi.fn(),
  goals: vi.fn(),
  systemParameters: vi.fn(),
  storageRouting: vi.fn(),
  accentVoiceSettings: vi.fn(),
  trialWordCount: vi.fn(),
  store: vi.fn(),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminSession: mocks.auth }))
vi.mock('@/modules/learning-rewards/admin-rule-service', () => ({ listRewardRules: mocks.rules }))
vi.mock('@/modules/learning-rewards/admin-progression-service', () => ({
  adminProgressionService: { list: mocks.progression },
}))
vi.mock('@/modules/learning-rewards/admin-buddy-service', () => ({
  listBuddyCatalog: mocks.buddies,
}))
vi.mock('@/modules/learning-rewards/admin-badge-service', () => ({
  listBadgeCatalog: mocks.badges,
}))
vi.mock('@/modules/learning-rewards/admin-goal-service', () => ({
  listGoalConfiguration: mocks.goals,
}))
vi.mock('@/modules/system-parameters/service', () => ({
  listSystemParameters: mocks.systemParameters,
  listStorageRouting: mocks.storageRouting,
  listAccentVoiceSettings: mocks.accentVoiceSettings,
  listTrialWordCount: mocks.trialWordCount,
}))
vi.mock('@/modules/purchases/store-settings', () => ({ listStoreSettings: mocks.store }))
vi.mock('@/components/parameter-settings-workbench', () => ({
  ParameterSettingsWorkbench: () => null,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`)
  },
}))

vi.mock('@/app/dashboard/(protected)/settings/parameters/system-actions', () => ({
  saveSystemParameterAction: vi.fn(),
  resetSystemParameterAction: vi.fn(),
  resetTrialWordCountAction: vi.fn(),
  saveStorageRoutingAction: vi.fn(),
  resetStorageRoutingAction: vi.fn(),
  saveAccentVoicesAction: vi.fn(),
  resetAccentVoicesAction: vi.fn(),
}))
vi.mock('@/components/crud-sheet', () => ({
  CrudSheet: ({
    title,
    trigger,
    children,
  }: {
    title: string
    trigger: React.ReactNode
    children: (context: {
      state: object
      formAction: () => void
      pending: boolean
    }) => React.ReactNode
  }) => (
    <>
      {trigger}
      {title === '编辑口音音色'
        ? children({ state: {}, formAction: () => {}, pending: false })
        : null}
    </>
  ),
}))

const accentVoiceSettings = {
  providerCode: 'fish',
  providerName: 'Fish Audio',
  revision: 17,
  voices: [{ voiceCode: 'reader', displayName: '朗读音色' }],
  accents: {
    american: { status: 'usable', voiceCode: 'reader', displayName: '朗读音色' },
    british: { status: 'unavailable' },
  },
} as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } })
  mocks.rules.mockResolvedValue([])
  mocks.progression.mockResolvedValue({
    levels: [{ level: 1, minimumXp: 0 }],
    maximumLevel: 30,
    forms: [],
  })
  mocks.buddies.mockResolvedValue([])
  mocks.badges.mockResolvedValue([])
  mocks.goals.mockResolvedValue({ presets: [], mapping: [], revision: 1 })
  mocks.systemParameters.mockResolvedValue({ value: 10, revision: null })
  mocks.accentVoiceSettings.mockResolvedValue(accentVoiceSettings)
  mocks.trialWordCount.mockResolvedValue({ value: 10, revision: null })
  mocks.storageRouting.mockResolvedValue({
    defaultBackend: 'local',
    overrides: { tts_reference: 's3', learner_avatar: 's3' },
    revision: 17,
  })
  mocks.store.mockResolvedValue({
    memberships: {
      quarterly: {
        suggestedNextProductId: 'fresh_quarter',
        currentItem: { productId: 'membership_quarter', name: '季度会员', priceFen: 6900 },
        scheduledSwitch: null,
        listed: false,
      },
      yearly: {
        suggestedNextProductId: 'fresh_year',
        currentItem: { productId: 'membership_year', name: '年度会员', priceFen: 19900 },
        scheduledSwitch: null,
        listed: false,
      },
    },
    tiers: [],
    wordbooks: [],
    revision: 18,
  })
})

describe('parameter management entry', () => {
  it('shows both accents and requires a replacement for an unavailable voice in the edit form', () => {
    const html = renderToStaticMarkup(
      <SystemParameterSettings
        parameter={{ value: 10, revision: null }}
        accentVoiceSettings={{ ...accentVoiceSettings, voices: [...accentVoiceSettings.voices] }}
      />,
    )
    expect(html).toContain('口音音色')
    expect(html).toContain('朗读音色')
    expect(html).toContain('原音色已不可用，请重新选择')
    expect(html).toContain('accent-voice-american')
    expect(html).toContain('accent-voice-british')
    expect(html).toContain('恢复默认')
  })

  it('loads the complete parameter snapshot with the authenticated administrator', async () => {
    const page = await ParameterSettingsPage()
    expect(page.props.rules).toEqual([])
    expect(page.props.settings.maximumLevel).toBe(30)
    expect(page.props.buddies).toEqual([])
    expect(page.props.badges).toEqual([])
    expect(page.props.timeZone).toBe('Asia/Shanghai')
    expect(page.props.systemParameters).toEqual({ value: 10, revision: null })
    expect(page.props.store).toMatchObject({
      memberships: {
        quarterly: { currentItem: { productId: 'membership_quarter', priceFen: 6900 } },
        yearly: { currentItem: { productId: 'membership_year', priceFen: 19900 } },
      },
      tiers: [],
      wordbooks: [],
      revision: 18,
    })
    expect(page.props.accentVoiceSettings).toEqual(accentVoiceSettings)
    expect(page.props.storageRouting).toEqual({
      defaultBackend: 'local',
      overrides: { tts_reference: 's3', learner_avatar: 's3' },
      revision: 17,
    })
    for (const service of [
      mocks.rules,
      mocks.progression,
      mocks.buddies,
      mocks.badges,
      mocks.goals,
      mocks.systemParameters,
      mocks.storageRouting,
      mocks.store,
    ]) {
      expect(service).toHaveBeenCalledWith(
        expect.objectContaining({ adminUserId: 'admin-1', role: 'admin' }),
      )
    }
  })
  it.each(['editor', 'publisher'])('rejects %s before reading parameter data', async (role) => {
    mocks.auth.mockResolvedValue({ user: { id: 'other', role } })
    await expect(ParameterSettingsPage()).rejects.toThrow('redirect:/dashboard/forbidden')
    expect(mocks.rules).not.toHaveBeenCalled()
    expect(mocks.progression).not.toHaveBeenCalled()
    expect(mocks.buddies).not.toHaveBeenCalled()
    expect(mocks.badges).not.toHaveBeenCalled()
    expect(mocks.goals).not.toHaveBeenCalled()
    expect(mocks.systemParameters).not.toHaveBeenCalled()
    expect(mocks.storageRouting).not.toHaveBeenCalled()
    expect(mocks.store).not.toHaveBeenCalled()
  })
  it('passes the effective storage backend to the shared editor', async () => {
    mocks.storageRouting.mockResolvedValue({ defaultBackend: 's3', overrides: {}, revision: null })
    const page = await ParameterSettingsPage()
    expect(page.props.storageRouting).toEqual({
      defaultBackend: 's3',
      overrides: {},
      revision: null,
    })
  })
  it('propagates storage configuration read errors', async () => {
    mocks.storageRouting.mockRejectedValue(new Error('Database unavailable'))
    await expect(ParameterSettingsPage()).rejects.toThrow('Database unavailable')
  })
  it('redirects old entry points to their matching sections', () => {
    expect(() => RewardSettingsPage()).toThrow(
      'redirect:/dashboard/settings/parameters?section=rewards',
    )
    expect(() => BuddySettingsPage()).toThrow(
      'redirect:/dashboard/settings/parameters?section=buddies',
    )
  })
})
