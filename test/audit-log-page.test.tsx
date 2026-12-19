import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const session = { user: { id: 'admin-1', role: 'publisher' as const } }
const listAuditLogs = vi.fn()
const getAuditLogEntry = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/dashboard/settings/audit',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/modules/auth/service', () => ({
  requireAdminPermission: vi.fn(async () => session),
}))
vi.mock('@/modules/audit/query-service', () => ({
  listAuditLogs: (...args: unknown[]) => listAuditLogs(...args),
  getAuditLogEntry: (...args: unknown[]) => getAuditLogEntry(...args),
  listAuditLogFilterOptions: vi.fn(async () => ({
    actions: [{ value: 'wordbook_release.activated', label: '发布词本版本' }],
    targetTypes: [{ value: 'wordbook_release', label: '词本发布版本' }],
    actors: [{ id: 'admin-1', name: '运营管理员' }],
    hasSystemRecords: true,
  })),
}))
vi.mock('@/components/ui/sheet', () => {
  const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return {
    Sheet: ({ children, open }: { children?: ReactNode; open?: boolean }) =>
      open ? <div data-open-sheet>{children}</div> : null,
    SheetContent: Pass,
    SheetDescription: Pass,
    SheetFooter: Pass,
    SheetHeader: Pass,
    SheetTitle: Pass,
  }
})

import AuditLogPage from '@/app/dashboard/(protected)/settings/audit/page'

function render(searchParams: Record<string, string>) {
  return AuditLogPage({ searchParams: Promise.resolve(searchParams) }).then((page) =>
    renderToStaticMarkup(page),
  )
}

const release = {
  id: 'log-1',
  action: 'wordbook_release.activated',
  actionLabel: '发布词本版本',
  targetType: 'wordbook_release',
  targetTypeLabel: '词本发布版本',
  targetId: '9c8b7a6f-5e4d-4c3b-a2b1-0f9e8d7c6b5a',
  requestId: 'req-1',
  domain: 'release',
  actor: { id: 'admin-1', name: '运营管理员' },
  createdAt: '2026-10-05T02:00:00.000Z',
}

describe('audit log page', () => {
  beforeEach(() => {
    listAuditLogs.mockReset()
    getAuditLogEntry.mockReset()
  })

  it('lists records in operator vocabulary with labelled filters and removable chips', async () => {
    listAuditLogs.mockResolvedValue({ items: [release], total: 1, page: 1, pageSize: 50 })

    const html = await render({ domain: 'release', from: '2026-10-01', actor: 'system' })

    expect(listAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        domain: 'release',
        actor: 'system',
        from: '2026-09-30T16:00:00.000Z',
        to: undefined,
      }),
      { adminUserId: 'admin-1', role: 'publisher' },
    )
    for (const label of ['领域', '操作人', '日期', 'ID', '更多条件', '动作', '对象类型']) {
      expect(html).toContain(label)
    }
    expect(html).toContain('发布词本版本')
    expect(html).toContain('wordbook_release.activated')
    expect(html).toContain('2026-10-05')
    expect(html).toContain('2026-10-05 10:00:00')
    expect(html).toContain('10:00:00')
    expect(html).toContain('>9c8b7a6f<')
    expect(html).toContain(
      'href="/dashboard/settings/audit?domain=release&amp;actor=system&amp;from=2026-10-01&amp;id=9c8b7a6f-5e4d-4c3b-a2b1-0f9e8d7c6b5a"',
    )
    expect(html).toContain('查看详情')
    expect(html).toContain('aria-label="移除 操作人：系统"')
    expect(html).toContain('aria-label="移除 2026-10-01 至 今天"')
    expect(html).not.toContain('data-open-sheet')
  })

  it('explains an invalid pasted ID beside the form and keeps the other filters', async () => {
    const html = await render({ domain: 'release', id: 'x'.repeat(161) })

    expect(listAuditLogs).not.toHaveBeenCalled()
    expect(html).toContain('这个 ID 超过 160 个字符，不像对象、请求或记录 ID')
    expect(html).toContain('其他筛选条件已保留')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('请先修正筛选条件')
    expect(html).toContain('<input type="hidden" name="domain" value="release"/>')
  })

  it('ignores an unknown domain or malformed date in a hand-edited URL', async () => {
    listAuditLogs.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 })

    const html = await render({ domain: 'unknown', from: '2026/10/01', action: 'word' })

    expect(listAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ domain: undefined, from: undefined, action: 'word' }),
      expect.anything(),
    )
    expect(html).not.toContain('Invalid')
    expect(html).not.toContain('name="domain" value="unknown"')
    expect(html).not.toContain('2026/10/01')
  })

  it('orders the record Sheet by object, change, same request and folded identifiers', async () => {
    listAuditLogs.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 })
    getAuditLogEntry.mockResolvedValue({
      ...release,
      id: '00000000-0000-4000-8000-000000000001',
      action: 'generation.provider_api_key.updated',
      actionLabel: '更换供应商密钥',
      targetType: 'generation_provider_version',
      targetTypeLabel: '模型供应商',
      domain: 'model_service',
      actor: null,
      metadata: { apiKey: '[REDACTED]', result: 'succeeded' },
      redactedFieldCount: 1,
      sameRequestCount: 3,
      objectHref: null,
    })

    const html = await render({ id: 'req-1', log: '00000000-0000-4000-8000-000000000001' })

    expect(html).toContain('data-open-sheet')
    expect(html).toContain('更换供应商密钥')
    expect(html).toContain('模型厂商')
    const order = ['对象', '变更内容', '同一请求', '技术标识'].map((heading) =>
      html.indexOf(`>${heading}<`),
    )
    expect(order.every((position) => position > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('已隐藏')
    expect(html).toContain('1 处敏感字段已在展示前隐藏。')
    expect(html).toContain('这次操作共产生 3 条记录。')
    expect(html).toContain('该对象的全部记录')
    expect(html).not.toContain('打开模型供应商')
    expect(html).not.toContain('删除')
  })
})
