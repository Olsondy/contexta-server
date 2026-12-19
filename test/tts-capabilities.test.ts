import { describe, expect, it } from 'vitest'
import {
  createDefaultVocabularyTrainingTtsCapability,
  recipeTtsCapabilitySchema,
  ttsContentSlotKeys,
} from '@/modules/content/generation/tts-capabilities'

describe('vocabulary training TTS capabilities', () => {
  it('turns on the American slots only, without enabling automatic calls', () => {
    const capability = createDefaultVocabularyTrainingTtsCapability()

    expect(ttsContentSlotKeys).toContain('word.pronunciation.uk')
    expect(capability.requiredSlots).toEqual([
      { slotKey: 'word.pronunciation.us', language: 'en', accent: 'american' },
      { slotKey: 'card.reading', language: 'en', accent: 'american' },
      { slotKey: 'question.context', language: 'en', accent: 'american' },
    ])
    expect(capability.autoGenerateByDefault).toBe(false)
  })

  it('validates the slot and accent of historical TTS requirements', () => {
    const capability = createDefaultVocabularyTrainingTtsCapability()
    expect(() =>
      recipeTtsCapabilitySchema.parse({
        ...capability,
        sourcePath: 'content.anything',
      }),
    ).toThrow()
    expect(() =>
      recipeTtsCapabilitySchema.parse({
        ...capability,
        requiredSlots: [{ slotKey: 'sense.example', language: 'en', accent: 'american' }],
      }),
    ).toThrow()
    expect(() =>
      recipeTtsCapabilitySchema.parse({
        ...capability,
        requiredSlots: [{ slotKey: 'word.pronunciation.us', language: 'en', accent: 'british' }],
      }),
    ).toThrow('TTS 内容槽位不支持该口音要求')
  })
})
