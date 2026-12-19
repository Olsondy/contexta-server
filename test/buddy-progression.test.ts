import { describe, expect, it } from 'vitest'
import { hasPublishedBuddyAssetBundle } from '@/modules/buddy-assets/registry'
import {
  accountLevelForXp,
  defineBuddyProgression,
  maximumAccountLevel,
  projectAccountLevel,
  projectSessionLevelUp,
  registeredAdvancedBuddyForms,
} from '@/modules/learning-rewards/buddy-progression'
import { basicBuddyFormId, findBuddy } from '@/modules/learning-rewards/buddy-registry'

describe('registered buddy progression', () => {
  it('registers the level limit without inventing default thresholds', () => {
    expect(maximumAccountLevel).toBe(30)
    expect(accountLevelForXp({ levels: [], forms: [] }, 100000)).toBe(1)
  })
  it('registers advanced forms only together with their published artwork', () => {
    for (const form of registeredAdvancedBuddyForms) {
      expect(findBuddy(form.buddyId)).toBeDefined()
      expect(form.formId).not.toBe(basicBuddyFormId)
      expect(hasPublishedBuddyAssetBundle(form.buddyId, form.formId)).toBe(true)
    }
  })
  it('uses inclusive XP boundaries with a structural Lv 1 floor', () => {
    const rules = defineBuddyProgression({
      levels: [
        { level: 1, minimumXp: 5 },
        { level: 2, minimumXp: 10 },
      ],
      forms: [],
    })
    expect([0, 4, 5, 9, 10, 100].map((xp) => accountLevelForXp(rules, xp))).toEqual([
      1, 1, 1, 1, 2, 2,
    ])
  })
  it('projects thresholds and session contributions from current committed XP', () => {
    const progression = defineBuddyProgression({
      levels: [
        { level: 1, minimumXp: 0 },
        { level: 2, minimumXp: 20 },
        { level: 3, minimumXp: 50 },
      ],
      forms: [],
    })
    expect(projectAccountLevel(progression, 0)).toEqual({
      level: 1,
      levelStartXp: 0,
      nextLevelXp: 20,
    })
    expect(projectAccountLevel(progression, 25)).toEqual({
      level: 2,
      levelStartXp: 20,
      nextLevelXp: 50,
    })
    expect(projectAccountLevel(progression, 50)).toEqual({
      level: 3,
      levelStartXp: 50,
      nextLevelXp: null,
    })
    expect(projectSessionLevelUp(progression, 25, 5)).toBeNull()
    expect(projectSessionLevelUp(progression, 25, 10)).toEqual({ from: 1, to: 2 })
    expect(projectSessionLevelUp(progression, 55, 50)).toEqual({ from: 1, to: 3 })
  })
  it('rejects ambiguous levels and unregistered or duplicate forms', () => {
    const levels = [
      { level: 1, minimumXp: 0 },
      { level: 2, minimumXp: 10 },
    ]
    const form = { buddyId: 'timi', formId: 'test-reading', requiredLevel: 2 }
    for (const invalid of [
      levels.slice().reverse(),
      [
        { level: 1, minimumXp: 0 },
        { level: 2, minimumXp: 0 },
      ],
    ])
      expect(() => defineBuddyProgression({ levels: invalid, forms: [] })).toThrow()
    for (const forms of [
      [form, form],
      [{ ...form, formId: 'base' }],
      [{ ...form, buddyId: 'unknown' }],
      [{ ...form, requiredLevel: 3 }],
      [{ ...form, formId: '../image' }],
    ])
      expect(() => defineBuddyProgression({ levels, forms })).toThrow()
  })
})
