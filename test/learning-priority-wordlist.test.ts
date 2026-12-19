import { describe, expect, it } from 'vitest'
import { suggestionFromWordlistEntry } from '@/modules/content/learning-priority/domain'
import { wordlistSuggestion } from '@/modules/content/learning-priority/wordlist-reference'

describe('word-list reference level (ADR 0096 §3, wordlist-reference.v1)', () => {
  it('suggests NAWL and NGSL beyond rank 1000 as high and the NGSL top 1000 as medium', () => {
    expect(suggestionFromWordlistEntry({ list: 'NGSL 1.2', rank: 1000 })?.level).toBe('medium')
    expect(suggestionFromWordlistEntry({ list: 'NGSL 1.2', rank: 1001 })?.level).toBe('high')
    expect(suggestionFromWordlistEntry({ list: 'NAWL 1.2', rank: null })).toMatchObject({
      level: 'high',
      basisLabel: 'NAWL 收录',
    })
    expect(suggestionFromWordlistEntry(null)).toBeNull()
  })

  it('reads the unmodified lists by exact headword, ignoring case and inflected forms', () => {
    expect(wordlistSuggestion('You')).toMatchObject({
      level: 'medium',
      basisLabel: 'NGSL 第 10 位',
      reference: { ruleVersion: 'wordlist-reference.v1', list: 'NGSL 1.2', rank: 10 },
    })
    expect(wordlistSuggestion('thirst')?.reference.rank).toBe(2809)
    expect(wordlistSuggestion('absorb')?.reference).toMatchObject({ list: 'NAWL 1.2', rank: null })
    expect(wordlistSuggestion('abdominal')?.level).toBe('high')
    // `haven` is an inflected form of `have` in NGSL, not a headword.
    expect(wordlistSuggestion('haven')).toBeNull()
    expect(wordlistSuggestion('Africa')).toBeNull()
  })
})
