import { createHash } from 'node:crypto'
import type { ReleaseContentSnapshotV1 } from '@/modules/content/release/contracts'

/** The frozen card reading text a fingerprint covers; audio references are not part of it. */
export type CardReadingText = Pick<
  ReleaseContentSnapshotV1['card']['reading'],
  'title' | 'paragraphs' | 'targetOccurrences'
>

/** Current likes of one card reading and whether the asking learner is among them. */
export type CardReadingLikeState = { count: number; likedByMe: boolean }

/** One like target: a Word and the fingerprint of the reading text. */
export type CardReadingLikeTarget = { wordId: string; cardReadingHash: string }

/**
 * SHA-256 over the reading's title, paragraphs (English and Chinese, by position) and target
 * occurrences (ADR 0097). Built from explicit arrays so key order and audio never matter.
 */
export function cardReadingFingerprint(reading: CardReadingText): string {
  const canonical = [
    [reading.title.en, reading.title.zh],
    [...reading.paragraphs]
      .sort((a, b) => a.position - b.position)
      .map((paragraph) => [paragraph.textEn, paragraph.translationZh]),
    reading.targetOccurrences.map((occurrence) => [occurrence.paragraph, occurrence.text]),
  ]
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

export type CardReadingLikeErrorCode = 'INVALID_INPUT'

export class CardReadingLikeError extends Error {
  constructor(
    message: string,
    readonly code: CardReadingLikeErrorCode,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'CardReadingLikeError'
  }
}
