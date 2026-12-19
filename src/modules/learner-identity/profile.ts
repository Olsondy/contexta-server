import { randomInt } from 'node:crypto'

/**
 * Default nicknames pair a short English given name with a two-character Chinese image, e.g.
 * `Luna·晨星`. Nicknames are not unique, so the combinations only need to read well side by side,
 * for example on a future leaderboard.
 */
export const learnerNicknameGivenNames = [
  'Ada',
  'Alex',
  'Amy',
  'Ben',
  'Cleo',
  'Dora',
  'Eli',
  'Emma',
  'Eva',
  'Finn',
  'Gina',
  'Hugo',
  'Ian',
  'Ivy',
  'Jade',
  'Jay',
  'Kai',
  'Kira',
  'Leo',
  'Lily',
  'Lucy',
  'Luna',
  'Max',
  'Mia',
  'Milo',
  'Nina',
  'Noah',
  'Nora',
  'Oscar',
  'Owen',
  'Rosa',
  'Ruby',
  'Ryan',
  'Sam',
  'Sara',
  'Theo',
  'Tina',
  'Toby',
  'Vera',
  'Zoe',
] as const

export const learnerNicknameImages = [
  '晨星',
  '晴空',
  '海风',
  '松果',
  '青柠',
  '白鸽',
  '云朵',
  '橘子',
  '暖阳',
  '星河',
  '竹影',
  '麦穗',
  '晚霞',
  '溪流',
  '萤火',
  '初雪',
  '春芽',
  '蓝鲸',
  '小鹿',
  '飞鸟',
  '书页',
  '墨香',
  '铅笔',
  '灯塔',
  '风筝',
  '纸鹤',
  '月光',
  '山茶',
  '薄荷',
  '葵花',
] as const

export const learnerAvatarPresetIds = Array.from(
  { length: 20 },
  (_, index) => `anonymous-avatar-${String(index + 1).padStart(2, '0')}`,
) as readonly string[]

export type LearnerProfileSeed = {
  nickname: string
  avatarPresetId: string
}

export function createLearnerProfileSeed(
  secureRandomIndex: (upperExclusive: number) => number = (upperExclusive) =>
    randomInt(upperExclusive),
): LearnerProfileSeed {
  const givenName =
    learnerNicknameGivenNames[secureRandomIndex(learnerNicknameGivenNames.length)] ?? 'Luna'
  const image = learnerNicknameImages[secureRandomIndex(learnerNicknameImages.length)] ?? '晨星'
  return {
    nickname: `${givenName}·${image}`,
    avatarPresetId:
      learnerAvatarPresetIds[secureRandomIndex(learnerAvatarPresetIds.length)] ??
      'anonymous-avatar-01',
  }
}

export function isLearnerAvatarPresetId(value: string): boolean {
  return learnerAvatarPresetIds.includes(value)
}

/** Versioned paths match the source files in public/avatars and their Garage copies. */
export function learnerAvatarPresetPath(avatarPresetId: string): string {
  return `/avatars/v1/${encodeURIComponent(avatarPresetId)}.webp`
}

export const learnerAvatarMaxUploadBytes = 2 * 1024 * 1024
export const learnerAvatarSizePixels = 256

/** Uploaded avatars are served from object storage through the Client API (ADR 0076). */
export function learnerCustomAvatarPath(avatarId: string): string {
  return `/api/v1/learner-avatars/${encodeURIComponent(avatarId)}`
}
