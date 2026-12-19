import { describe, expect, it } from 'vitest'
import {
  initialLevelThresholds,
  planRewardParameters,
} from '../scripts/rewards/reward-parameter-plan'

const unconfigured = (code: string, questionType: string | null = null) => ({
  code,
  questionType,
  configured: false,
  amount: null,
  thresholdPercent: null,
  enabled: false,
})
const detective = { buddyId: 'dalmatian', formId: 'detective', requiredLevel: null }
const gentleman = { buddyId: 'dalmatian', formId: 'gentleman', requiredLevel: null }
const forms = [detective, gentleman]

describe('reward parameter initialization plan', () => {
  it('fills an empty environment with the ADR 0050 values', () => {
    const plan = planRewardParameters(
      [unconfigured('activeCorrectnessBonus'), unconfigured('correctAnswerBonus', 'true-false.v1')],
      { levels: [], forms },
    )
    expect(plan.rules).toEqual([
      {
        eventCode: 'activeCorrectnessBonus',
        questionType: null,
        amount: 1,
        thresholdPercent: 80,
        enabled: true,
      },
      {
        eventCode: 'correctAnswerBonus',
        questionType: 'true-false.v1',
        amount: 3,
        thresholdPercent: null,
        enabled: true,
      },
    ])
    expect(plan.progression?.levels.map((level) => level.minimumXp)).toEqual([
      ...initialLevelThresholds,
    ])
    expect(plan.progression?.forms.map((form) => form.requiredLevel)).toEqual([10, 30])
    expect(plan.blocked).toEqual([])
  })

  it('keeps configured operator decisions and only adds missing form levels', () => {
    const levels = Array.from({ length: 30 }, (_, index) => ({
      level: index + 1,
      minimumXp: index * 7,
    }))
    const plan = planRewardParameters(
      [
        {
          ...unconfigured('repeatPracticeDailyLimit'),
          configured: true,
          amount: 50,
          enabled: true,
        },
      ],
      { levels, forms: [{ ...detective, requiredLevel: 12 }, gentleman] },
    )
    expect(plan.rules).toEqual([])
    expect(plan.progression).toEqual({
      levels,
      forms: [
        { buddyId: 'dalmatian', formId: 'detective', requiredLevel: 12 },
        { buddyId: 'dalmatian', formId: 'gentleman', requiredLevel: 30 },
      ],
    })
    expect(plan.kept).toEqual([
      'global:repeatPracticeDailyLimit keeps amount 50, threshold null, enabled true',
      'account levels keep the configured 30 thresholds',
      'dalmatian:detective keeps required level 12',
    ])
  })

  it('blocks form levels outside the configured range instead of guessing', () => {
    const plan = planRewardParameters([], {
      levels: [{ level: 1, minimumXp: 0 }],
      forms,
    })
    expect(plan.progression).toBeNull()
    expect(plan.blocked).toHaveLength(2)
  })
})
