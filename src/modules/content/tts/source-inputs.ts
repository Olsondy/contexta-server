import type { ContentPackageV2 } from '@/modules/content/generation/content-package-v2'
import { projectContentPackageV2ToAdminDto } from '@/modules/content/generation/content-package-v2-adapter'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { RecipeTtsCapability } from '@/modules/content/generation/tts-capabilities'
import { type TtsSourceInput, ttsSourceInputSchema } from './contracts'

/** The only content texts audio is generated from. */
export type TtsSourceTexts = {
  lemma: string
  reading: { contextId: string; title: string; paragraphs: string[] } | null
  questions: Array<{ questionKey: string; contextText: string }>
}

/**
 * Expected audio slots and their text hashes. The full package and the lightweight audio overview
 * both go through this function, so they cannot disagree about what a slot should say.
 */
export function ttsSourceInputsFromTexts(
  capability: RecipeTtsCapability,
  texts: TtsSourceTexts,
): TtsSourceInput[] {
  const result: TtsSourceInput[] = []
  for (const requirement of capability.requiredSlots) {
    if (
      requirement.slotKey === 'word.pronunciation.us' ||
      requirement.slotKey === 'word.pronunciation.uk'
    ) {
      const sourceText = texts.lemma
      result.push(
        ttsSourceInputSchema.parse({
          ...requirement,
          slotInstanceKey: requirement.slotKey,
          contentRef: null,
          sourceText,
          sourceTextHash: stableGenerationHash(sourceText),
        }),
      )
      continue
    }
    if (requirement.slotKey === 'card.reading') {
      // A package always has a reading; texts without one simply have no reading slot.
      if (!texts.reading) continue
      const sourceText = [texts.reading.title, ...texts.reading.paragraphs].join('\n\n')
      result.push(
        ttsSourceInputSchema.parse({
          ...requirement,
          slotInstanceKey: requirement.slotKey,
          contentRef: texts.reading.contextId,
          sourceText,
          sourceTextHash: stableGenerationHash(sourceText),
        }),
      )
      continue
    }
    for (const question of texts.questions) {
      const sourceText = question.contextText
      result.push(
        ttsSourceInputSchema.parse({
          ...requirement,
          slotInstanceKey: `${requirement.slotKey}:${question.questionKey}`,
          contentRef: question.questionKey,
          sourceText,
          sourceTextHash: stableGenerationHash(sourceText),
        }),
      )
    }
  }
  return result
}

export function extractTtsSourceInputs(input: {
  capability: RecipeTtsCapability
  packageValue: ContentPackageV2
  lemma: string
}): TtsSourceInput[] {
  const projection = projectContentPackageV2ToAdminDto(input.packageValue)
  const reading = projection.exercise.anchorReading
  return ttsSourceInputsFromTexts(input.capability, {
    lemma: input.lemma,
    reading: { contextId: reading.contextId, title: reading.title, paragraphs: reading.paragraphs },
    questions: projection.exercise.questions.map((question) => ({
      questionKey: question.questionKey,
      contextText: question.context.text,
    })),
  })
}
