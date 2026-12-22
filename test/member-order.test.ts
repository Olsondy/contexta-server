import { describe, expect, it } from 'vitest'
import { shuffleMemberWordIds } from '@/modules/content/generation/member-order'

describe('shuffleMemberWordIds', () => {
  it('reorders by the random source and leaves the supplied list untouched', () => {
    const supplied = ['a', 'b', 'c', 'd']
    expect(shuffleMemberWordIds(supplied, () => 0)).toEqual(['b', 'c', 'd', 'a'])
    expect(supplied).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps every word exactly once', () => {
    const supplied = Array.from({ length: 200 }, (_, index) => `word-${index}`)
    const shuffled = shuffleMemberWordIds(supplied)
    expect(shuffled).toHaveLength(supplied.length)
    expect(new Set(shuffled)).toEqual(new Set(supplied))
  })
})
