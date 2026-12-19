import { describe, expect, it } from 'vitest'
import {
  createProgressionDraft,
  type ProgressionSettings,
  progressionErrorTarget,
  progressionFormData,
  validateProgressionDraft,
} from '@/components/account-level-settings-state'

function settings(maximumLevel = 30): ProgressionSettings {
  return {
    maximumLevel,
    levels: Array.from({ length: maximumLevel }, (_, index) => ({
      level: index + 1,
      minimumXp: index * 100,
    })),
    forms: [],
  }
}

describe('account level editing', () => {
  it('submits only the level thresholds, leaving advanced form levels to the buddy editor', () => {
    const config = settings()
    config.forms = [
      {
        buddyId: 'strawberry',
        formId: 'advanced',
        name: '进阶',
        buddyName: '草莓',
        requiredLevel: 20,
      },
    ]
    const draft = createProgressionDraft(config)
    draft['level-2'] = '90'
    draft['level-25'] = '2410'
    const payload = progressionFormData(draft)
    expect(Array.from(payload.keys())).toHaveLength(30)
    expect(payload.get('level-2')).toBe('90')
    expect(payload.get('level-25')).toBe('2410')
    expect(payload.get('level-30')).toBe('2900')
    expect(payload.has('form-strawberry-advanced')).toBe(false)
    expect(validateProgressionDraft(draft, config)).toEqual({})
  })
  it('locates a non-increasing XP threshold among all levels', () => {
    const config = settings()
    const draft = createProgressionDraft(config)
    draft['level-16'] = '1400'
    const errors = validateProgressionDraft(draft, config)
    expect(errors['levels.15.minimumXp']).toEqual(['累计 XP 必须高于上一级'])
    expect(progressionErrorTarget(errors, config)).toEqual({ id: 'level-16' })
  })
  it('allows trailing blanks but locates the first hole in a configured range', () => {
    const config = settings()
    const draft = createProgressionDraft(config)
    draft['level-30'] = ''
    expect(validateProgressionDraft(draft, config)).toEqual({})
    draft['level-11'] = ''
    expect(progressionErrorTarget(validateProgressionDraft(draft, config), config)).toEqual({
      id: 'level-11',
    })
    expect(progressionFormData(draft).get('level-30')).toBe('')
  })
  it.each(['-1', '2.5', '2147483648', 'NaN', 'Infinity'])(
    'rejects invalid threshold %s',
    (value) => {
      const config = settings()
      const draft = createProgressionDraft(config)
      draft['level-30'] = value
      expect(validateProgressionDraft(draft, config)['levels.29.minimumXp']).toBeDefined()
    },
  )
  it('requires level one to start at zero', () => {
    const config = settings()
    const draft = createProgressionDraft(config)
    draft['level-1'] = ''
    expect(validateProgressionDraft(draft, config)['levels.0.minimumXp']).toBeDefined()
    draft['level-1'] = '1'
    expect(validateProgressionDraft(draft, config)['levels.0.minimumXp']).toBeDefined()
  })
  it('derives complete payloads from the supplied maximum', () => {
    const config = settings(60)
    const draft = createProgressionDraft(config)
    expect(Array.from(progressionFormData(draft).keys())).toHaveLength(60)
    expect(validateProgressionDraft(draft, config)).toEqual({})
  })
})
