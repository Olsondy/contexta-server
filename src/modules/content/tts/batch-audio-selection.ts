import { z } from 'zod'
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'

export const defaultAudioKinds = {
  american: { word: true, reading: true, question: false },
  british: { word: true },
} as const

export type AudioAccent = keyof typeof defaultAudioKinds
export type AudioKind = keyof typeof defaultAudioKinds.american

const kinds = z.strictObject({
  word: z.boolean(),
  reading: z.boolean().optional(),
  question: z.boolean().optional(),
})

export const batchAudioSelectionSchema = z.strictObject({
  enabled: z.boolean(),
  accents: z
    .strictObject({
      american: kinds.optional(),
      british: kinds.optional(),
    })
    .superRefine((accents, ctx) => {
      for (const [accent, selection] of Object.entries(accents)) {
        const registered = defaultAudioKinds[accent as AudioAccent]
        for (const kind of Object.keys(selection ?? {})) {
          if (!Object.hasOwn(registered, kind))
            ctx.addIssue({
              code: 'custom',
              path: [accent, kind],
              message: '该口音不支持此音频种类',
            })
        }
      }
    }),
})

export type BatchAudioSelection = z.infer<typeof batchAudioSelectionSchema>

export type BatchAudioOptions = {
  providerName: string
  accents: Partial<Record<AudioAccent, { voiceName: string }>>
}

/**
 * The audio content is expected to have. British pronunciation follows the accent voices;
 * question contexts are optional, like the card's question switch, and count only for content
 * that has taken them up.
 */
export function expectedTtsCapability({
  british,
  questionContext,
}: {
  british: boolean
  questionContext: boolean
}): RecipeTtsCapability {
  return {
    schemaVersion: 'recipe-tts-capability.v1',
    autoGenerateByDefault: false,
    requiredSlots: [
      { slotKey: 'word.pronunciation.us', language: 'en', accent: 'american' },
      ...(british
        ? [{ slotKey: 'word.pronunciation.uk', language: 'en', accent: 'british' } as const]
        : []),
      { slotKey: 'card.reading', language: 'en', accent: 'american' },
      ...(questionContext
        ? [{ slotKey: 'question.context', language: 'en', accent: 'american' } as const]
        : []),
    ],
  }
}

export function batchTtsCapability(selection: BatchAudioSelection): RecipeTtsCapability {
  const capability = expectedTtsCapability({ british: true, questionContext: true })
  return {
    ...capability,
    requiredSlots: capability.requiredSlots.filter(({ accent, slotKey }) => {
      const chosen = selection.accents[accent]
      if (!selection.enabled || !chosen) return false
      if (slotKey === 'card.reading') return chosen.reading
      if (slotKey === 'question.context') return chosen.question
      return chosen.word
    }),
  }
}

export function defaultBatchAudioSelection(
  options: BatchAudioOptions | null,
  enabled = true,
): BatchAudioSelection {
  return {
    enabled: Boolean(options) && enabled,
    accents: {
      ...(options?.accents.american ? { american: { ...defaultAudioKinds.american } } : {}),
      ...(options?.accents.british ? { british: { ...defaultAudioKinds.british } } : {}),
    },
  }
}
