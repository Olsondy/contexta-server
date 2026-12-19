export const rewardRuleDefinitions = [
  { code: 'repeatPracticeDailyLimit', label: '重复练习每日上限', unit: 'XP', hasThreshold: false },
  { code: 'questionHandledFirst', label: '首次练习题目', unit: 'XP', hasThreshold: false },
  { code: 'questionHandledRepeat', label: '复习或重练题目', unit: 'XP', hasThreshold: false },
  { code: 'correctAnswerBonus', label: '主动答对加成', unit: 'XP', hasThreshold: false },
  { code: 'firstWordCompletion', label: '首次完成单词', unit: '积分', hasThreshold: false },
  { code: 'activeCorrectnessBonus', label: '主动答对率达标', unit: '积分', hasThreshold: true },
] as const

export const rewardRuleCodes = rewardRuleDefinitions.map((rule) => rule.code)
export type RewardRuleCode = (typeof rewardRuleDefinitions)[number]['code']

export const xpRuleCodes = [
  'questionHandledFirst',
  'questionHandledRepeat',
  'correctAnswerBonus',
] as const
export type XpRuleCode = (typeof xpRuleCodes)[number]
export const xpQuestionTypes = ['single-choice.v1', 'true-false.v1'] as const
export type XpQuestionType = (typeof xpQuestionTypes)[number]
export const xpQuestionTypeLabels: Record<XpQuestionType, string> = {
  'single-choice.v1': '单选题',
  'true-false.v1': '判断题',
}
export function xpQuestionType(type: 'single_choice' | 'true_false'): XpQuestionType {
  return type === 'single_choice' ? 'single-choice.v1' : 'true-false.v1'
}
