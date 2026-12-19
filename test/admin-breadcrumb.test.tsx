import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AdminBreadcrumb, resolveAdminBreadcrumbs } from '@/components/admin-breadcrumb'

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/dashboard'),
}))

describe('resolveAdminBreadcrumbs', () => {
  it('shows the overview by its menu name, with or without a trailing slash', () => {
    expect(resolveAdminBreadcrumbs('/dashboard')).toEqual([{ label: '运营概览' }])
    expect(resolveAdminBreadcrumbs('/dashboard/')).toEqual([{ label: '运营概览' }])
  })

  it('prefixes each menu destination with its sidebar group', () => {
    expect(resolveAdminBreadcrumbs('/dashboard/word-library')).toEqual([
      { label: '资产' },
      { label: '词条管理' },
    ])
    expect(resolveAdminBreadcrumbs('/dashboard/tasks')).toEqual([
      { label: '创作' },
      { label: '任务中心' },
    ])
    expect(resolveAdminBreadcrumbs('/dashboard/redemption-codes')).toEqual([
      { label: '账户' },
      { label: '兑换码' },
    ])
    expect(resolveAdminBreadcrumbs('/dashboard/settings/generation')).toEqual([
      { label: '系统' },
      { label: '模型厂商' },
    ])
  })

  it('links the destination from its detail pages', () => {
    expect(resolveAdminBreadcrumbs('/dashboard/words/word_toefl_001')).toEqual([
      { label: '资产' },
      { label: '内容管理', href: '/dashboard/words' },
      { label: '词条详情' },
    ])
    expect(resolveAdminBreadcrumbs('/dashboard/wordbooks/toefl-core')).toEqual([
      { label: '资产' },
      { label: '词本管理', href: '/dashboard/wordbooks' },
      { label: '词本详情' },
    ])
  })

  it('does not confuse destinations that share a path prefix', () => {
    expect(resolveAdminBreadcrumbs('/dashboard/word-library')[1]).toEqual({ label: '词条管理' })
    expect(resolveAdminBreadcrumbs('/dashboard/words')[1]).toEqual({ label: '内容管理' })
  })

  it('places legacy question pages under content management', () => {
    expect(resolveAdminBreadcrumbs('/dashboard/questions/word_001/q_1')).toEqual([
      { label: '资产' },
      { label: '内容管理', href: '/dashboard/words' },
      { label: '词条题目' },
    ])
  })

  it('shows pages outside the menu by name only', () => {
    expect(resolveAdminBreadcrumbs('/dashboard/lookup')).toEqual([{ label: '按 ID 查找' }])
    expect(resolveAdminBreadcrumbs('/dashboard/forbidden')).toEqual([{ label: '访问受限' }])
  })
})

describe('AdminBreadcrumb rendering', () => {
  it('renders the group as plain text and links the destination on a detail page', async () => {
    const { usePathname } = await import('next/navigation')
    vi.mocked(usePathname).mockReturnValue('/dashboard/words/123')

    const html = renderToStaticMarkup(createElement(AdminBreadcrumb))
    expect(html).toContain('资产')
    expect(html).not.toContain('href="/dashboard"')
    expect(html).toContain('href="/dashboard/words"')
    expect(html).toContain('data-slot="breadcrumb-separator"')
    expect(html).toContain('data-slot="breadcrumb-page"')
    expect(html).toContain('词条详情')
  })
})
