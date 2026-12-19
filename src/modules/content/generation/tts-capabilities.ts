import { z } from 'zod'

export const ttsContentSlotKeys = [
  'word.pronunciation.us',
  'word.pronunciation.uk',
  'card.reading',
  'question.context',
] as const

export const ttsContentSlotKeySchema = z.enum(ttsContentSlotKeys)
export type TtsContentSlotKey = z.infer<typeof ttsContentSlotKeySchema>

/** How the admin names each kind of audio. */
export const ttsContentSlotLabels: Record<TtsContentSlotKey, string> = {
  'word.pronunciation.us': '单词美音',
  'word.pronunciation.uk': '单词英音',
  'card.reading': '词卡阅读',
  'question.context': '题目语境',
}

export const ttsAccentRequirements = ['american', 'british'] as const
export const ttsAccentRequirementSchema = z.enum(ttsAccentRequirements)
export type TtsAccentRequirement = z.infer<typeof ttsAccentRequirementSchema>

/** One kind of audio a revision needs, in the accent its content freezes. */
export type TtsAudioSlot = { slotKey: TtsContentSlotKey; accent: TtsAccentRequirement }

/** Per kind of audio: how many revisions need it, and in which accents. */
export type TtsAudioKindSummary = Array<{
  slotKey: TtsContentSlotKey
  count: number
  accents: TtsAccentRequirement[]
}>

export function summarizeAudioKinds(revisions: ReadonlyArray<readonly TtsAudioSlot[]>) {
  return ttsContentSlotKeys.flatMap((slotKey) => {
    const matching = revisions.filter((slots) => slots.some((slot) => slot.slotKey === slotKey))
    if (matching.length === 0) return []
    const accents = new Set(
      matching.flatMap((slots) =>
        slots.filter((slot) => slot.slotKey === slotKey).map((slot) => slot.accent),
      ),
    )
    return [
      {
        slotKey,
        count: matching.length,
        accents: ttsAccentRequirements.filter((accent) => accents.has(accent)),
      },
    ]
  }) satisfies TtsAudioKindSummary
}

export type TtsContentSlotRegistration = {
  key: TtsContentSlotKey
  label: string
  description: string
  sourceExtractorKey:
    | 'word.lemma'
    | 'card.english-title-and-paragraphs'
    | 'question.english-context'
  cardinality: 'one' | 'per-question'
  allowedAccents: readonly TtsAccentRequirement[]
}

export const vocabularyTrainingTtsContentSlots: readonly TtsContentSlotRegistration[] = [
  {
    key: 'word.pronunciation.us',
    label: '单词美音',
    description: '使用美式英语口音朗读 lemma。',
    sourceExtractorKey: 'word.lemma',
    cardinality: 'one',
    allowedAccents: ['american'],
  },
  {
    key: 'word.pronunciation.uk',
    label: '单词英音',
    description: '使用英式英语口音朗读 lemma。',
    sourceExtractorKey: 'word.lemma',
    cardinality: 'one',
    allowedAccents: ['british'],
  },
  {
    key: 'card.reading',
    label: '词卡阅读',
    description: '依次朗读英文标题和英文段落。',
    sourceExtractorKey: 'card.english-title-and-paragraphs',
    cardinality: 'one',
    allowedAccents: ['american', 'british'],
  },
  {
    key: 'question.context',
    label: '题目语境',
    description: '分别朗读每道题自身的英文题目语境。',
    sourceExtractorKey: 'question.english-context',
    cardinality: 'per-question',
    allowedAccents: ['american', 'british'],
  },
]

const slotRegistrationByKey = new Map(
  vocabularyTrainingTtsContentSlots.map((slot) => [slot.key, slot]),
)

export const ttsContentSlotRequirementSchema = z.strictObject({
  slotKey: ttsContentSlotKeySchema,
  language: z.literal('en'),
  accent: ttsAccentRequirementSchema,
})

export const recipeTtsCapabilitySchema = z
  .strictObject({
    schemaVersion: z.literal('recipe-tts-capability.v1'),
    requiredSlots: z.array(ttsContentSlotRequirementSchema).max(ttsContentSlotKeys.length),
    autoGenerateByDefault: z.boolean(),
  })
  .superRefine((capability, context) => {
    const seenSlots = new Set<TtsContentSlotKey>()
    for (const [index, requirement] of capability.requiredSlots.entries()) {
      if (seenSlots.has(requirement.slotKey)) {
        context.addIssue({
          code: 'custom',
          path: ['requiredSlots', index, 'slotKey'],
          message: 'TTS 内容槽位不能重复',
        })
      }
      seenSlots.add(requirement.slotKey)
      const registration = slotRegistrationByKey.get(requirement.slotKey)
      if (!registration?.allowedAccents.includes(requirement.accent)) {
        context.addIssue({
          code: 'custom',
          path: ['requiredSlots', index, 'accent'],
          message: 'TTS 内容槽位不支持该口音要求',
        })
      }
    }
    if (capability.autoGenerateByDefault && capability.requiredSlots.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['autoGenerateByDefault'],
        message: '没有必需 TTS 内容槽位时不能默认自动生成',
      })
    }
  })

export type RecipeTtsCapability = z.infer<typeof recipeTtsCapabilitySchema>

export const vocabularyTrainingRecipeConfigurationSchema = z.strictObject({
  schemaVersion: z.literal('vocabulary-training-capability.v1'),
})

// Keep historical bytes in hash-verified snapshots. Current configuration and scheme
// compilation have no consumer for this retired field.
export const frozenVocabularyTrainingRecipeConfigurationSchema =
  vocabularyTrainingRecipeConfigurationSchema.extend({ tts: z.unknown().optional() })

export type VocabularyTrainingRecipeConfiguration = z.infer<
  typeof vocabularyTrainingRecipeConfigurationSchema
>

// MVP turns on American audio only (ADR 0062); British pronunciation can be enabled in the
// agent configuration at any time and is filled once a British voice is available.
export function createDefaultVocabularyTrainingTtsCapability(): RecipeTtsCapability {
  return recipeTtsCapabilitySchema.parse({
    schemaVersion: 'recipe-tts-capability.v1',
    requiredSlots: [
      { slotKey: 'word.pronunciation.us', language: 'en', accent: 'american' },
      { slotKey: 'card.reading', language: 'en', accent: 'american' },
      { slotKey: 'question.context', language: 'en', accent: 'american' },
    ],
    autoGenerateByDefault: false,
  })
}
