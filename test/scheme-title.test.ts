import { describe, expect, it } from 'vitest'
import {
  defaultSchemeTitle,
  resolveSchemeProposalTitle,
} from '@/modules/content/generation/scheme-title'

describe('scheme title', () => {
  it('distinguishes default titles by objective sequence within a conversation', () => {
    expect(defaultSchemeTitle(1)).toBe('内容生成方案 · 01')
    expect(defaultSchemeTitle(2)).toBe('内容生成方案 · 02')
    expect(defaultSchemeTitle(12)).toBe('内容生成方案 · 12')
  })

  it('replaces the generic fallback but preserves a proposed custom title', () => {
    expect(resolveSchemeProposalTitle('内容生成方案', 3)).toBe('内容生成方案 · 03')
    expect(resolveSchemeProposalTitle('  B2 研究方法短训练  ', 3)).toBe('B2 研究方法短训练')
  })

  it('rejects invalid objective sequences', () => {
    expect(() => defaultSchemeTitle(0)).toThrow('Objective sequence must be a positive integer')
  })
})
