import { Children, type ComponentProps, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LearnerDetailPage from '@/app/dashboard/(protected)/learners/[accountId]/page'
import LearnersPage from '@/app/dashboard/(protected)/learners/page'
import { AlertConfirmButton } from '@/components/action-buttons'
import {
  LearnerAccountActions,
  LearnerAccountSummary,
  LearnerEvents,
  LearnerSessionActions,
  LearnerSessions,
  learnerDisplayName,
} from '@/components/learner-detail-content'
import type { AdminLearnerDetail } from '@/modules/learner-identity/contracts'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  list: vi.fn(),
  detail: vi.fn(),
  suspend: vi.fn(),
  restore: vi.fn(),
  revoke: vi.fn(),
  revokeAll: vi.fn(),
  redirect: vi.fn(),
}))
vi.mock('@/modules/auth/service', () => ({ requireAdminPermission: mocks.auth }))
vi.mock('@/modules/learner-identity/production', () => ({
  createProductionLearnerIdentityService: () => ({
    listLearners: mocks.list,
    getLearnerDetail: mocks.detail,
  }),
}))
vi.mock('@/modules/wordbook-entitlements/service', () => ({
  createWordbookEntitlementService: () => ({
    listAccountEntitlements: async () => [],
    summarizeAccountEntitlements: async () => new Map(),
  }),
  listEntitlementWordbooks: async () => [],
}))
vi.mock('@/app/dashboard/actions/entitlements', () => ({
  grantEntitlementAction: vi.fn(),
  revokeEntitlementAction: vi.fn(),
}))
vi.mock('@/app/dashboard/actions/learners', () => ({
  suspendLearnerAction: mocks.suspend,
  restoreLearnerAction: mocks.restore,
  revokeLearnerSessionAction: mocks.revoke,
  revokeAllLearnerSessionsAction: mocks.revokeAll,
  resetLearnerAvatarAction: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/dashboard/learners',
  useSearchParams: () => new URLSearchParams(),
  redirect: mocks.redirect,
}))

const id = 'f53baebc-9638-4d34-9185-ad196d5823d0'
const detail: AdminLearnerDetail = {
  accountId: id,
  status: 'active',
  nickname: null,
  avatarPresetId: null,
  customAvatarId: null,
  loginProviders: ['wechat'],
  maskedPhone: '138****2046',
  activeSessionCount: 20,
  lastAuthenticatedAt: new Date('2026-10-03T00:00:00Z'),
  createdAt: new Date('2026-09-12T00:00:00Z'),
  securityVersion: 1,
  sessions: [
    {
      id: 'session-active',
      accountId: id,
      channel: 'wechat',
      familyId: 'family',
      securityVersion: 1,
      client: null,
      issuedAt: new Date('2026-10-02T00:00:00Z'),
      lastUsedAt: new Date('2026-10-03T00:00:00Z'),
      revokedAt: null,
      active: true,
      networkRegion: { country: '中国', province: '广东省', city: '深圳市' },
    },
    {
      id: 'session-revoked',
      accountId: id,
      channel: 'qq',
      familyId: 'family-old',
      securityVersion: 1,
      client: null,
      issuedAt: new Date('2026-09-12T00:00:00Z'),
      lastUsedAt: new Date('2026-09-13T00:00:00Z'),
      revokedAt: new Date('2026-09-14T00:00:00Z'),
      active: false,
      networkRegion: null,
    },
  ],
  events: [],
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ user: { id: 'admin-1', role: 'admin' } })
  mocks.list.mockResolvedValue({ items: [detail], total: 21, page: 2, pageSize: 20 })
  mocks.detail.mockResolvedValue(detail)
})
const page = (params: Record<string, string> = {}) =>
  LearnersPage({ searchParams: Promise.resolve(params) })
function actions(node: ReactNode): Array<ComponentProps<typeof AlertConfirmButton>> {
  const found: Array<ComponentProps<typeof AlertConfirmButton>> = []
  Children.forEach(node, (child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return
    if (
      child.type === AlertConfirmButton &&
      isValidElement<ComponentProps<typeof AlertConfirmButton>>(child)
    )
      found.push(child.props)
    else found.push(...actions(child.props.children))
  })
  return found
}

describe('learner management page', () => {
  it('reads details only when an account is selected, after administrator authorization', async () => {
    await page()
    expect(mocks.auth).toHaveBeenCalledWith({ learner: ['read'] })
    expect(mocks.detail).not.toHaveBeenCalled()
    const selected = await page({ account: id })
    expect(mocks.detail).toHaveBeenCalledWith(id, { adminUserId: 'admin-1', role: 'admin' })
    expect(selected.props.accountId).toBe(id)
    expect(selected.props.name).toBe('未设置昵称')
  })
  it('does not read any account data after authorization fails', async () => {
    mocks.auth.mockRejectedValueOnce(new Error('forbidden'))
    await expect(page({ account: id })).rejects.toThrow('forbidden')
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.detail).not.toHaveBeenCalled()
  })
  it('preserves search, status and page in drawer links and closing navigation', async () => {
    const result = await page({ q: '林', status: 'active', page: '2', account: id, tab: 'events' })
    const close = new URL(result.props.closeHref, 'http://example.test')
    expect(Object.fromEntries(close.searchParams)).toEqual({ q: '林', status: 'active', page: '2' })
    const html = renderToStaticMarkup(result.props.children)
    expect(html).toContain(`page=2&amp;account=${id}`)
    expect(html).not.toContain('tab=events')
    expect(html).toContain('name="status" value="active"')
    expect(html).toContain('查看详情')
  })
  it('shows the login location on sessions and the requester IP on account records', async () => {
    mocks.detail.mockResolvedValueOnce({
      ...detail,
      events: [
        {
          id: 'event-login',
          action: 'learner.auth.wechat_login_succeeded',
          actor: 'learner',
          internalReason: null,
          ipAddress: '2001:db8:3272:d8d0::539e',
          occurredAt: new Date('2026-10-02T00:00:00Z'),
        },
      ],
    })
    const result = await page({ account: id })
    const sessions = renderToStaticMarkup(result.props.sessions)
    expect(sessions).toContain('登录地')
    expect(sessions).toContain('广东省 深圳市')
    expect(sessions).toContain('未知')
    const events = renderToStaticMarkup(result.props.events)
    expect(events).toContain('2001:db8:3272:d8d0::539e')
  })
  it('supports a selected account outside the current list page', async () => {
    mocks.list.mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 20 })
    const result = await page({ account: id, q: 'not-matching' })
    expect(result.props.sessions).not.toBeNull()
    expect(result.props.closeHref).toBe('/dashboard/learners?q=not-matching')
  })
  it('keeps a recoverable panel for invalid or missing accounts without querying malformed IDs', async () => {
    const invalid = await page({ account: 'not-a-uuid', page: '2' })
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(invalid.props.actions).toBeNull()
    expect(renderToStaticMarkup(invalid.props.summary)).toContain('找不到该学员')
    mocks.detail.mockResolvedValueOnce(null)
    const missing = await page({ account: id })
    expect(missing.props.sessions).toBeNull()
    expect(missing.props.closeHref).toBe('/dashboard/learners')
  })
  it('retains table headings and distinguishes empty data, filtered data and empty pages', async () => {
    for (const [params, total, expected] of [
      [{}, 0, '暂无学员'],
      [{ q: 'missing' }, 0, '没有符合条件的学员'],
      [{ page: '9' }, 21, '当前页没有学员'],
    ] as const) {
      mocks.list.mockResolvedValueOnce({ items: [], total, page: 1, pageSize: 20 })
      const result = await page(params)
      const html = renderToStaticMarkup(result.props.children)
      expect(html).toContain('<thead')
      expect(html).toContain(expected)
      const body = html.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1]
      expect(body).not.toContain('<button')
    }
  })
  it('retains legacy detail URLs through an authorized redirect to the drawer', async () => {
    await LearnerDetailPage({ params: Promise.resolve({ accountId: id }) })
    expect(mocks.auth).toHaveBeenCalledWith({ learner: ['read'] })
    expect(mocks.redirect).toHaveBeenCalledWith(`/dashboard/learners?account=${id}`)
    expect(mocks.detail).not.toHaveBeenCalled()
  })
})

describe('learner detail operations', () => {
  it('binds account actions to the selected account and requires reasons', async () => {
    const data = new FormData()
    data.set('note', '核查完成')
    for (const status of ['active', 'suspended'] as const) {
      const [action] = actions(
        LearnerAccountActions({ learner: { ...detail, status }, canManage: true }),
      )
      expect(action?.noteRequired).toBe(true)
      await action?.action({}, data)
      expect(status === 'active' ? mocks.suspend : mocks.restore).toHaveBeenCalledWith(id, {}, data)
    }
    for (const status of ['closurePending', 'closed'] as const)
      expect(LearnerAccountActions({ learner: { ...detail, status }, canManage: true })).toBeNull()
    expect(LearnerAccountActions({ learner: detail, canManage: false })).toBeNull()
  })
  it('binds revocation to the exact active session, with no controls for revoked sessions', async () => {
    const controls = [
      ...actions(LearnerSessions({ learner: detail, canManage: true })),
      ...actions(LearnerSessionActions({ learner: detail, canManage: true })),
    ]
    expect(controls).toHaveLength(2)
    const data = new FormData()
    await controls.find((item) => item.triggerLabel === '撤销')?.action({}, data)
    expect(mocks.revoke).toHaveBeenCalledWith(id, 'session-active', {}, data)
    await controls.find((item) => item.triggerLabel === '撤销全部会话')?.action({}, data)
    expect(mocks.revokeAll).toHaveBeenCalledWith(id, {}, data)
    expect(actions(LearnerSessions({ learner: detail, canManage: false }))).toHaveLength(0)
    expect(actions(LearnerSessionActions({ learner: detail, canManage: false }))).toHaveLength(0)
    expect(
      actions(LearnerSessionActions({ learner: { ...detail, status: 'closed' }, canManage: true })),
    ).toHaveLength(0)
    expect(
      actions(LearnerSessions({ learner: { ...detail, status: 'closed' }, canManage: true })),
    ).toHaveLength(0)
  })
  it('labels the count within recent sessions without claiming a full account count', () => {
    const html = renderToStaticMarkup(
      <LearnerSessions learner={detail} canManage={false} />,
    ).replace(/<[^>]+>/g, '')
    expect(html).toContain('最近 2 条会话 · 其中 1 条有效')
    expect(html).not.toContain('20 条有效')
  })
  it('explains pending closure and never labels missing nicknames as anonymous accounts', () => {
    expect(learnerDisplayName(detail)).toBe('未设置昵称')
    expect(learnerDisplayName({ ...detail, status: 'closed' })).toBe('已关闭账户')
    expect(
      renderToStaticMarkup(
        <LearnerAccountSummary
          learner={{ ...detail, status: 'closurePending' }}
          canManage={false}
        />,
      ),
    ).toContain('管理员不能取消关闭')
    expect(renderToStaticMarkup(<LearnerEvents learner={detail} />)).toContain('暂无账户记录')
  })
  it('offers the preset reset only to managers of an account showing an uploaded avatar', () => {
    const uploaded = { ...detail, customAvatarId: '0b8f8f6e-6f8a-4f0e-9b39-3c3f1c1d2e4f' }
    expect(renderToStaticMarkup(<LearnerAccountSummary learner={uploaded} canManage />)).toContain(
      '恢复默认头像',
    )
    expect(
      renderToStaticMarkup(<LearnerAccountSummary learner={uploaded} canManage={false} />),
    ).not.toContain('恢复默认头像')
    expect(
      renderToStaticMarkup(<LearnerAccountSummary learner={detail} canManage />),
    ).not.toContain('恢复默认头像')
  })
})
