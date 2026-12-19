import { describe, expect, it } from 'vitest'
import { findSimilarThemes, normalizeThemeName } from '@/modules/content/theme-similarity'

const themes = [
  { id: 'data', name: '数据与趋势', archived: false },
  { id: 'check', name: '检查点验证主题', archived: true },
  { id: 'check2', name: '检查点验证主题二', archived: false },
]

describe('theme similarity', () => {
  it('normalizes width, case and whitespace', () => {
    expect(normalizeThemeName('  ＣＡＭＰＵＳ   Life ')).toBe('campus life')
  })
  it('matches bigram overlap and containment, ordering active before archived', () => {
    expect(findSimilarThemes('数据趋势', themes).map((theme) => theme.id)).toEqual(['data'])
    expect(findSimilarThemes('检查点', themes).map((theme) => theme.id)).toEqual([
      'check2',
      'check',
    ])
  })
  it('ignores spaces in bigrams and ranks by score within an archive state', () => {
    const candidates = [
      { id: 'long', name: '检查点验证主题二', archived: false },
      { id: 'short', name: '检查点验证主题', archived: false },
    ]
    expect(findSimilarThemes('检 查 点', candidates).map((theme) => theme.id)).toEqual([
      'short',
      'long',
    ])
  })
  it('excludes unrelated, empty, exact normalized matches and the edited identity', () => {
    expect(findSimilarThemes('烹饪美食', themes)).toEqual([])
    expect(findSimilarThemes(' ', themes)).toEqual([])
    expect(findSimilarThemes(' 数据与趋势 ', themes)).toEqual([])
    expect(findSimilarThemes('数据趋势', themes, 'data')).toEqual([])
  })
})
