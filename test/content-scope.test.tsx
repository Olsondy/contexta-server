import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ContentScopeCell } from '@/components/content-scope-cell'
import { contentScopeText, uniqueContentScopes } from '@/modules/content/content-scope-presentation'

describe('content scope', () => {
  it('keeps one purpose under two themes as two scopes', () => {
    const scopes = [
      { purposeName: '雅思语境', themeName: '数据与趋势' },
      { purposeName: '雅思语境', themeName: '留学生活' },
      { purposeName: '雅思语境', themeName: '数据与趋势' },
    ]
    expect(uniqueContentScopes(scopes)).toHaveLength(2)
    expect(contentScopeText(scopes)).toBe('雅思语境 · 数据与趋势、雅思语境 · 留学生活')
  })

  it('writes the purpose alone when a legacy record has no theme', () => {
    expect(contentScopeText([{ purposeName: '日常英语', themeName: null }])).toBe('日常英语')
  })

  it('shows one scope in place and several behind their count', () => {
    const single = renderToStaticMarkup(
      createElement(ContentScopeCell, {
        scopes: [{ purposeName: '托福语境', themeName: '综合语境' }],
      }),
    )
    expect(single).toContain('托福语境')
    expect(single).toContain('综合语境')
    expect(single).not.toContain('<button')

    const several = renderToStaticMarkup(
      createElement(ContentScopeCell, {
        scopes: [
          { purposeName: '雅思语境', themeName: '数据与趋势' },
          { purposeName: '学术写作', themeName: '留学生活' },
        ],
      }),
    )
    expect(several).toContain('2 个用途主题')
    expect(several).toContain(
      'aria-label="查看 2 个用途主题：雅思语境 · 数据与趋势，学术写作 · 留学生活"',
    )
  })
})
