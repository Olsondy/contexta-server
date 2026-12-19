import { describe, expect, it } from 'vitest'
import { learningPurposeCodeSchema } from '@/modules/content/generation/learning-purpose'
import { resolveLearningPurpose } from '@/modules/content/generation/learning-purpose-resolver'

describe('learning purpose code allocation', () => {
  it('keeps the stable derived code when unoccupied', () => {
    expect(resolveLearningPurpose(' ＤＡＴＡ  Practice ').code).toBe(
      resolveLearningPurpose('data practice').code,
    )
  })
  it('allocates a valid unique fallback when a renamed purpose retains the old code', () => {
    const original = resolveLearningPurpose('数据练习')
    const occupied = new Set([original.code])
    const recreated = resolveLearningPurpose('数据练习', occupied)
    expect(recreated.code).not.toBe(original.code)
    expect(learningPurposeCodeSchema.parse(recreated.code)).toBe(recreated.code)
    expect(recreated.normalizedName).toBe(original.normalizedName)
    occupied.add(recreated.code)
    const third = resolveLearningPurpose('数据练习', occupied)
    expect(occupied.has(third.code)).toBe(false)
    expect(learningPurposeCodeSchema.safeParse(third.code).success).toBe(true)
  })
})
