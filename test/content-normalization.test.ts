import { describe, expect, it } from 'vitest'
import { escapeLike, normalizeLemma, splitLemmaList } from '@/modules/content/word-rules'

describe('normalizeLemma', () => {
  it('lowercases the lemma', () => {
    expect(normalizeLemma('Ubiquitous')).toBe('ubiquitous')
    expect(normalizeLemma('IELTS')).toBe('ielts')
  })

  it('trims surrounding whitespace', () => {
    expect(normalizeLemma('  persist  ')).toBe('persist')
  })

  it('collapses internal whitespace into single spaces', () => {
    expect(normalizeLemma('take   part in')).toBe('take part in')
    expect(normalizeLemma('take\tpart\nin')).toBe('take part in')
  })

  it('keeps inner apostrophes and hyphens', () => {
    expect(normalizeLemma('Catch-22')).toBe('catch-22')
    expect(normalizeLemma("D'accord")).toBe("d'accord")
  })
})

describe('splitLemmaList', () => {
  it('splits on commas and line breaks but keeps phrases whole', () => {
    expect(splitLemmaList('Party, afford，infect、postgraduate')).toEqual([
      'party',
      'afford',
      'infect',
      'postgraduate',
    ])
    expect(splitLemmaList('take part in;\nlook after, party, party')).toEqual([
      'take part in',
      'look after',
      'party',
    ])
    expect(splitLemmaList('take part in')).toEqual(['take part in'])
  })
})

describe('escapeLike', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLike('50%')).toBe('50\\%')
    expect(escapeLike('a_b')).toBe('a\\_b')
    expect(escapeLike('a\\b')).toBe('a\\\\b')
  })
})
