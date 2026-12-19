/** Stable award identifiers and presentation order; material never changes award eligibility. */
export const rewardBadgeIds = [
  'accountWelcome',
  'firstWordCompletion',
  'firstReviewSession',
  'firstDailyGoal',
  'firstCorrectedMistake',
  'thirtyWordsCompletion',
  'perfectWordGroup',
  'firstBuddyRedemption',
  'firstWordbookCompletion',
  'sevenPracticeDays',
  'maxAccountLevel',
  'yearlyMembershipActivated',
] as const

export type BuiltinRewardBadgeId = (typeof rewardBadgeIds)[number]

/** Configured catalog entries use server-generated stable identifiers. */
export type RewardBadgeId = string

export function badgeMaterial(id: RewardBadgeId): 'silver' | 'gold' {
  return [
    'firstWordbookCompletion',
    'sevenPracticeDays',
    'maxAccountLevel',
    'yearlyMembershipActivated',
  ].includes(id)
    ? 'gold'
    : 'silver'
}
