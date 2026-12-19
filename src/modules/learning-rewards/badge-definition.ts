import { z } from 'zod'
import generated from '@/modules/badge-assets/registry.generated.json'

export const configurableBadgeActions = [
  'wordCompletion',
  'reviewCompleted',
  'practiceDay',
  'dailyGoal',
  'correctedMistake',
  'accountCreated',
  'wordbookCompletion',
] as const
/** These milestones are fixed builtins, not configurable award templates. */
export const builtinMilestoneActions = [
  'perfectWordGroup',
  'buddyRedemption',
  'maxAccountLevel',
  'yearlyMembershipActivated',
] as const
export const badgeActions = [...configurableBadgeActions, ...builtinMilestoneActions] as const
export type BadgeAction = (typeof badgeActions)[number]
export const badgeActionLabels: Record<BadgeAction, string> = {
  wordCompletion: '学完一个单词',
  reviewCompleted: '完成一轮复习',
  practiceDay: '完成一日练习',
  dailyGoal: '达成当日目标',
  correctedMistake: '复习答对曾经答错的题',
  accountCreated: '创建正式账户',
  wordbookCompletion: '完整学完一个词本',
  perfectWordGroup: '新学题组全部首次答对',
  buddyRedemption: '首次使用积分兑换伙伴',
  maxAccountLevel: '达到当前最高账户等级',
  yearlyMembershipActivated: '激活年度会员',
}
export const cumulativeBadgeActions: readonly BadgeAction[] = [
  'wordCompletion',
  'reviewCompleted',
  'practiceDay',
  'wordbookCompletion',
]
export const badgeIdSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,99}$/u)
export const badgeVersionSchema = z.string().regex(/^[a-f0-9]{16}$/u)
export type BadgeDefinition = {
  id: string
  name: string
  description: string
  material: 'silver' | 'gold'
  action: BadgeAction
  threshold: number
  assetVersion: string
  builtin: boolean
  enabled: boolean
}
const defaults: Array<[string, string, string, BadgeAction, number]> = [
  ['accountWelcome', '初次相遇', '欢迎来到语境自修，一起开启学习旅程。', 'accountCreated', 1],
  ['firstWordCompletion', '点亮第一词', '每一段成长，都从第一个单词开始。', 'wordCompletion', 1],
  ['firstReviewSession', '温故知新', '再次相遇，让记忆更加清晰。', 'reviewCompleted', 1],
  ['firstDailyGoal', '今日有成', '完成今天的小目标，留下成长的印记。', 'dailyGoal', 1],
  ['firstCorrectedMistake', '拨云见晴', '曾经的困惑，也能成为前进的脚步。', 'correctedMistake', 1],
  [
    'thirtyWordsCompletion',
    '积微成著',
    '三十个词的积累，让语境渐渐有了回响。',
    'wordCompletion',
    30,
  ],
  [
    'perfectWordGroup',
    '一气呵成',
    '整组题目一气答对，这一词的语境已稳稳掌握。',
    'perfectWordGroup',
    1,
  ],
  [
    'firstBuddyRedemption',
    '结伴同行',
    '迎来第一位积分兑换的伙伴，学习路上不再孤单。',
    'buddyRedemption',
    1,
  ],
  [
    'firstWordbookCompletion',
    '一册功成',
    '从第一词到最后一词，完成属于你的一册。',
    'wordbookCompletion',
    1,
  ],
  ['sevenPracticeDays', '七日同行', '七天的陪伴，积累自己的学习节奏。', 'practiceDay', 7],
  ['maxAccountLevel', '登峰造极', '抵达最高等级，每一步积累皆成风景。', 'maxAccountLevel', 1],
  [
    'yearlyMembershipActivated',
    '岁岁相伴',
    '成为年度会员，开启整年无界语境自修。',
    'yearlyMembershipActivated',
    1,
  ],
]
export const defaultBadgeDefinitions: readonly BadgeDefinition[] = defaults.map(
  ([id, name, description, action, threshold]) => {
    const asset = generated.assets.find((entry) => entry.badgeId === id)
    if (!asset) throw new Error(`Missing default badge asset: ${id}`)
    return {
      id,
      name,
      description,
      action,
      threshold,
      material: asset.material as 'silver' | 'gold',
      assetVersion: asset.version,
      builtin: true,
      enabled: true,
    }
  },
)
export function badgeCondition(definition: Pick<BadgeDefinition, 'action' | 'threshold'>): string {
  const { action, threshold } = definition
  if (action === 'perfectWordGroup')
    return '完整完成一个单词的新学题组，每道题首次作答均正确，且没有查看答案或跳过。'
  if (action === 'buddyRedemption') return '首次使用积分兑换一个伙伴，不含免费伙伴领取。'
  if (action === 'maxAccountLevel') return '达到当前配置的最高账户等级；等级阶梯须至少包含两级。'
  if (action === 'yearlyMembershipActivated') return '首次激活年度会员（365 天全库付费词本权益）。'
  if (action === 'dailyGoal') return '首次达到当天已设置的学习目标。'
  if (action === 'correctedMistake') return '首次在复习中主动答对同一复习范围内曾答错的题目。'
  if (action === 'accountCreated') return '首次创建正式账户。'
  if (action === 'wordCompletion')
    return threshold === 1 ? '首次完成一个单词的学习。' : `累计学完 ${threshold} 个不同单词。`
  if (action === 'reviewCompleted')
    return threshold === 1 ? '首次完成一轮完整复习。' : `累计完成 ${threshold} 轮复习。`
  if (action === 'practiceDay')
    return `累计 ${threshold} 个练习日，无须连续；每天完成一轮练习或复习。`
  return threshold === 1
    ? '首次学完任意一个当前可用词本的全部已发布单词。'
    : `累计学完 ${threshold} 本不同词本。`
}

/**
 * Builtin rules live in code. The legacy NOT NULL action column accepts only configurable
 * actions, so new fixed milestones use an inert compatibility value in override rows.
 * readBadgeCatalog always restores builtin actions from code; this value is never an award rule.
 */
export function persistedBadgeAction(
  definition: Pick<BadgeDefinition, 'builtin' | 'action'>,
): (typeof configurableBadgeActions)[number] {
  const configurable = configurableBadgeActions.find((action) => action === definition.action)
  if (configurable) return configurable
  if (definition.builtin) return 'accountCreated'
  throw new Error('Builtin milestones cannot be configured as custom badge actions')
}
