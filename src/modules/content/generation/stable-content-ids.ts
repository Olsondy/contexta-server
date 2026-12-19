import { stableGenerationHash } from '@/modules/content/generation/stable-hash'

function stablePublicId(namespace: string, parts: readonly string[]): string {
  const hex = stableGenerationHash({ namespace, parts })
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function stableSensePublicId(wordId: string, senseKey: string): string {
  return stablePublicId('word-sense', [wordId, senseKey])
}

export function stableQuestionPublicId(revisionId: string, questionKey: string): string {
  return stablePublicId('revision-question', [revisionId, questionKey])
}

export function stableOptionPublicId(
  revisionId: string,
  questionKey: string,
  optionKey: string,
): string {
  return stablePublicId('revision-question-option', [revisionId, questionKey, optionKey])
}
