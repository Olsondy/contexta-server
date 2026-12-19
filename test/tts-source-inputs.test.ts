import { describe, expect, it } from 'vitest'
import { MockAgentContentGenerationProvider } from '@/modules/content/generation/mock-agent-provider'
import { runGenerationStages } from '@/modules/content/generation/stage-runner'
import { createDefaultVocabularyTrainingTtsCapability } from '@/modules/content/generation/tts-capabilities'
import { extractTtsSourceInputs } from '@/modules/content/tts/source-inputs'
import { validGenerationInput } from './fixtures/generation-input'

describe('TTS source extraction', () => {
  it('extracts only registered frozen slots from the generated content package', async () => {
    const base = validGenerationInput()
    const generationInput = {
      ...base,
      scheme: {
        ...base.scheme,
        tts: {
          ...createDefaultVocabularyTrainingTtsCapability(),
          requiredSlots: [
            ...createDefaultVocabularyTrainingTtsCapability().requiredSlots,
            {
              slotKey: 'word.pronunciation.uk' as const,
              language: 'en' as const,
              accent: 'british' as const,
            },
          ],
        },
      },
    }
    const generated = await runGenerationStages(
      generationInput,
      new MockAgentContentGenerationProvider(),
    )
    if (generated.status !== 'succeeded') throw new Error('Expected valid generated package')

    const inputs = extractTtsSourceInputs({
      capability: generationInput.scheme.tts,
      packageValue: generated.package,
      lemma: generationInput.word.lemma,
    })
    expect(inputs.filter((item) => item.slotKey === 'word.pronunciation.us')).toHaveLength(1)
    expect(inputs.filter((item) => item.slotKey === 'word.pronunciation.uk')).toHaveLength(1)
    expect(inputs.filter((item) => item.slotKey === 'card.reading')).toHaveLength(1)
    expect(inputs.filter((item) => item.slotKey === 'question.context')).toHaveLength(10)
    expect(inputs.find((item) => item.slotKey === 'card.reading')?.sourceText).toContain(
      'Checking Familiar Systems',
    )
    expect(
      inputs
        .filter((item) => item.slotKey === 'question.context')
        .every((item) => item.slotInstanceKey.startsWith('question.context:question-')),
    ).toBe(true)
    expect(inputs.every((item) => /^[a-f0-9]{64}$/.test(item.sourceTextHash))).toBe(true)
  })
})
