// Initial reward parameters for a new environment (ADR 0047 / ADR 0050). Operations data only:
// the runtime never falls back to these values, and existing operator decisions are never replaced.

export const initialRewardRules = [
  { eventCode: 'questionHandledFirst', amount: 1, thresholdPercent: null },
  { eventCode: 'questionHandledRepeat', amount: 1, thresholdPercent: null },
  { eventCode: 'correctAnswerBonus', amount: 1, thresholdPercent: null },
  { eventCode: 'repeatPracticeDailyLimit', amount: 30, thresholdPercent: null },
  // ADR 0047 takes its initial points from the Client ADR 0024 example.
  { eventCode: 'firstWordCompletion', amount: 1, thresholdPercent: null },
  { eventCode: 'activeCorrectnessBonus', amount: 1, thresholdPercent: 80 },
] as const

export const initialQuestionTypeRules = {
  'single-choice.v1': { questionHandledFirst: 1, questionHandledRepeat: 1, correctAnswerBonus: 5 },
  'true-false.v1': { questionHandledFirst: 1, questionHandledRepeat: 1, correctAnswerBonus: 3 },
} as const

export const initialLevelThresholds = [
  0, 20, 50, 90, 140, 200, 270, 350, 440, 540, 690, 930, 1260, 1680, 2190, 2790, 3480, 4260, 5130,
  6090, 7140, 8280, 9510, 10830, 12240, 13740, 15330, 17010, 18780, 20640,
] as const

export const initialFormLevels: Record<string, number> = {
  'dalmatian:detective': 10,
  'dalmatian:street-cool': 20,
  'dalmatian:gentleman': 30,
  'calf:scholar': 12,
  'calf:gardener': 22,
  'calf:explorer': 30,
}

export type CurrentRule = {
  code: string
  questionType: string | null
  configured: boolean
  amount: number | null
  thresholdPercent: number | null
  enabled: boolean
}
export type CurrentProgression = {
  levels: readonly { level: number; minimumXp: number }[]
  forms: readonly { buddyId: string; formId: string; requiredLevel: number | null }[]
}
export type RuleInput = {
  eventCode: string
  questionType: string | null
  amount: number
  thresholdPercent: number | null
  enabled: true
}
export type ProgressionInput = {
  levels: { level: number; minimumXp: number }[]
  forms: { buddyId: string; formId: string; requiredLevel: number }[]
}
export type RewardParameterPlan = {
  rules: RuleInput[]
  progression: ProgressionInput | null
  kept: string[]
  blocked: string[]
}

function initialRule(rule: CurrentRule): RuleInput | null {
  if (rule.questionType === null) {
    const value = initialRewardRules.find((item) => item.eventCode === rule.code)
    return value ? { ...value, questionType: null, enabled: true } : null
  }
  const amounts =
    initialQuestionTypeRules[rule.questionType as keyof typeof initialQuestionTypeRules]
  const amount = amounts?.[rule.code as keyof typeof amounts]
  return amount === undefined
    ? null
    : {
        eventCode: rule.code,
        questionType: rule.questionType,
        amount,
        thresholdPercent: null,
        enabled: true,
      }
}

/** Fill only what is missing; report configured values that differ from the initial ones. */
export function planRewardParameters(
  rules: readonly CurrentRule[],
  progression: CurrentProgression,
): RewardParameterPlan {
  const plan: RewardParameterPlan = { rules: [], progression: null, kept: [], blocked: [] }
  for (const rule of rules) {
    const initial = initialRule(rule)
    const key = `${rule.questionType ?? 'global'}:${rule.code}`
    if (!initial) {
      if (!rule.configured) plan.blocked.push(`${key} has no initial value`)
      continue
    }
    if (!rule.configured) {
      plan.rules.push(initial)
    } else if (
      rule.amount !== initial.amount ||
      rule.thresholdPercent !== initial.thresholdPercent ||
      !rule.enabled
    ) {
      plan.kept.push(
        `${key} keeps amount ${rule.amount}, threshold ${rule.thresholdPercent}, enabled ${rule.enabled}`,
      )
    }
  }

  const levels =
    progression.levels.length > 0
      ? progression.levels.map(({ level, minimumXp }) => ({ level, minimumXp }))
      : initialLevelThresholds.map((minimumXp, index) => ({ level: index + 1, minimumXp }))
  if (
    progression.levels.length > 0 &&
    initialLevelThresholds.some((xp, index) => progression.levels[index]?.minimumXp !== xp)
  ) {
    plan.kept.push(`account levels keep the configured ${progression.levels.length} thresholds`)
  }
  let formsMissing = false
  const forms: ProgressionInput['forms'] = []
  for (const form of progression.forms) {
    const key = `${form.buddyId}:${form.formId}`
    if (form.requiredLevel !== null) {
      forms.push({ buddyId: form.buddyId, formId: form.formId, requiredLevel: form.requiredLevel })
      if (initialFormLevels[key] !== undefined && initialFormLevels[key] !== form.requiredLevel)
        plan.kept.push(`${key} keeps required level ${form.requiredLevel}`)
      continue
    }
    const initial = initialFormLevels[key]
    if (initial === undefined || initial > levels.length) {
      plan.blocked.push(`${key} needs a required level within the configured levels`)
      continue
    }
    forms.push({ buddyId: form.buddyId, formId: form.formId, requiredLevel: initial })
    formsMissing = true
  }
  // The progression Service saves levels and every registered form together.
  if (
    plan.blocked.every((item) => !item.includes('required level')) &&
    (progression.levels.length === 0 || formsMissing)
  ) {
    plan.progression = { levels, forms }
  }
  return plan
}
