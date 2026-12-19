import { LearnerIdentityError } from '@/modules/learner-identity/domain'

const forbiddenNicknameCharacter = /[\p{Cc}\p{Zl}\p{Zp}]/u
const visibleNicknameContent = /[\p{L}\p{N}\p{P}\p{S}]/u
const nicknameSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })

export function normalizeLearnerNickname(rawNickname: string): string {
  const nickname = rawNickname.normalize('NFC').trim()
  const length = Array.from(nicknameSegmenter.segment(nickname)).length
  if (
    length < 1 ||
    length > 24 ||
    forbiddenNicknameCharacter.test(nickname) ||
    !visibleNicknameContent.test(nickname)
  ) {
    throw new LearnerIdentityError(
      '昵称需为 1–24 个可见字符，且不能包含控制符或换行',
      'INVALID_INPUT',
    )
  }
  return nickname
}
