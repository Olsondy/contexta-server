export const avatarUploadLimitParameter = {
  key: 'learner.avatar_upload_limit',
  label: '头像上传次数上限',
  defaultValue: 10,
  minimum: 1,
  maximum: 100,
} as const

/**
 * Paid wordbooks let learners study this many leading words without an entitlement (ADR 0104 §2).
 * A multiple of the Client home's word group size, so trial words fill whole groups.
 */
export const trialWordCountParameter = {
  key: 'wordbook.trial_word_count',
  label: '付费词本试学词数',
  defaultValue: 12,
  minimum: 4,
  maximum: 100,
  step: 4,
} as const

export const storageRoutingParameter = {
  key: 'storage.resource_overrides',
  label: '资源存储映射',
  defaultValue: {},
} as const

export const accentVoicesParameter = {
  key: 'audio.accent_voices',
  label: '口音音色',
  defaultValue: { american: null, british: null },
} as const

export const audioAccents = [
  { key: 'american', label: '美音' },
  { key: 'british', label: '英音' },
] as const

export const accentVoicesSettingsPath =
  '/dashboard/settings/parameters?section=system&systemTab=editable#audio-accent-voices'

export type AccentVoiceSettings = {
  revision: number | null
  providerName: string | null
  providerCode: string | null
  voices: { voiceCode: string; displayName: string }[]
  accents: Record<
    (typeof audioAccents)[number]['key'],
    | { status: 'unset' | 'unavailable' }
    | { status: 'usable'; voiceCode: string; displayName: string }
  >
}
