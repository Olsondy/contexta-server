import { describe, expect, it } from 'vitest'
import {
  adminDestinations,
  adminSidebarDestinations,
  searchAdminDestinations,
} from '@/components/admin-destinations'

const labels = (query: string, role: 'editor' | 'publisher' | 'admin' = 'admin') =>
  searchAdminDestinations(query, role).destinations.map((item) => item.label)
const hrefs = (query: string, role: 'editor' | 'publisher' | 'admin') =>
  searchAdminDestinations(query, role).destinations.map((item) => item.href)

describe('command panel destination search (ADR 0054)', () => {
  it('places base Word maintenance before Content Management in sidebar and search', () => {
    const content = adminSidebarDestinations('editor').filter((item) => item.group === 'content')
    expect(content.slice(0, 2).map((item) => item.href)).toEqual([
      '/dashboard/word-library',
      '/dashboard/words',
    ])
    expect(searchAdminDestinations('词条管理', 'editor').destinations[0]).toMatchObject({
      label: '词条管理',
      href: '/dashboard/word-library',
      permission: { content: ['read'] },
    })
  })
  it('lists the sidebar destinations for an empty query', () => {
    expect(searchAdminDestinations('  ', 'admin').destinations).toEqual(
      adminSidebarDestinations('admin'),
    )
    expect(labels('')).not.toContain('调用记录')
  })

  it('finds pages by full, prefix and partial names', () => {
    expect(labels('词条审核')[0]).toBe('审核队列')
    expect(labels('词本')).toContain('词本管理')
    expect(labels('发布')).toContain('词本管理')
    expect(labels('审核')).toContain('审核队列')
  })

  it('finds second-level sections and tabs by name, parent and keyword', () => {
    expect(labels('调用记录')).toEqual(['调用记录'])
    expect(labels('XP')).toContain('题型 XP')
    expect(labels('密钥')).toContain('文生模型')
    // The former names still find the renamed sections.
    expect(labels('模型供应商')).toContain('文生模型')
    expect(labels('语音服务')).toContain('语音模型')
    expect(labels('业务配置 等级')).toContain('账户等级')
    expect(labels('参数管理')).toContain('业务配置')
    expect(searchAdminDestinations('题型 XP', 'admin').destinations[0]).toMatchObject({
      parent: '业务配置 / 奖励规则',
      href: '/dashboard/settings/parameters?section=rewards&tab=question',
    })
  })

  it('ranks name prefixes before parent and keyword matches', () => {
    expect(labels('模型')).toEqual([
      '模型厂商',
      '模型概览',
      '文生模型',
      '语音模型',
      '调用记录',
      '配置记录',
    ])
  })

  it('finds store configuration by product actions within parameter management', () => {
    for (const query of ['商品', '价格', '上架', '下架', 'store']) {
      expect(searchAdminDestinations(query, 'admin').destinations).toContainEqual(
        expect.objectContaining({
          label: '商品参数',
          parent: '业务配置',
          href: '/dashboard/settings/parameters?section=store',
        }),
      )
    }
    expect(hrefs('商品', 'editor')).toEqual([])
    expect(hrefs('商品', 'publisher')).toEqual([])
  })

  it('returns nothing for a query that matches no destination', () => {
    expect(labels('不存在的页面')).toEqual([])
  })

  it('hides destinations the role cannot open, sections included', () => {
    expect(hrefs('模型', 'editor')).toEqual([])
    expect(hrefs('审计', 'editor')).toEqual([])
    expect(hrefs('学习者', 'publisher')).toEqual([])
    expect(hrefs('调用', 'publisher')).toContain('/dashboard/settings/generation?section=calls')
    expect(hrefs('审计', 'publisher')).toContain('/dashboard/settings/audit')
    expect(hrefs('伙伴', 'publisher')).toEqual([])
    expect(hrefs('勋章', 'publisher')).toEqual([])
    expect(hrefs('勋章', 'admin')).toContain('/dashboard/settings/parameters?section=badges')
    expect(hrefs('伙伴', 'admin')).toContain('/dashboard/settings/parameters?section=buddies')
    expect(hrefs('学习者', 'admin')).toContain('/dashboard/learners')
    expect(hrefs('内容助手', 'editor')).toContain('/dashboard/content-plans')
  })

  it('treats only a complete UUID as an object ID', () => {
    const id = '0f8d1c2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f'
    expect(searchAdminDestinations(`  ${id} `, 'editor').objectId).toBe(id)
    expect(searchAdminDestinations(id.toUpperCase(), 'editor').objectId).toBe(id.toUpperCase())
    expect(searchAdminDestinations(id.slice(0, -1), 'editor').objectId).toBeNull()
    expect(searchAdminDestinations('词条', 'editor').objectId).toBeNull()
  })

  it('declares each destination once, with sections under an existing page', () => {
    const ids = adminDestinations.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    const pages = new Set(
      adminDestinations.filter((item) => !item.parent).map((item) => item.label),
    )
    for (const section of adminDestinations.filter((item) => item.parent)) {
      expect(pages.has(section.parent?.split(' / ')[0] ?? '')).toBe(true)
    }
  })
})
