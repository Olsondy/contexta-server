import { and, desc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import {
  audioAssets,
  revisionContentModules,
  wordPronunciationBindings,
  wordRevisions,
  words,
} from '@/db/schema'
import type { DbHandle, DbTransaction } from '@/modules/audit/service'
import { pronunciationPayloadV1Schema } from '@/modules/content/generation/content-modules/pronunciation-v1'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import { readingKey } from './reading-key'

export function readingFacts(phonetic: string | null | undefined) {
  const key = readingKey(phonetic)
  return { phonetic: key ? (phonetic ?? null) : null, readingKey: key }
}

export function pronunciationReading(payload: unknown, accent: TtsAccentRequirement) {
  const parsed = pronunciationPayloadV1Schema.safeParse(payload)
  return readingFacts(parsed.success ? parsed.data[accent === 'british' ? 'uk' : 'us'] : null)
}

export const pronunciationModuleFilter = and(
  eq(revisionContentModules.moduleType, 'pronunciation'),
  eq(revisionContentModules.schemaVersion, 'pronunciation.v1'),
)

/** Match the default order across content scopes, whose revision numbers are independent. */
export async function loadDefaultPronunciations(wordIds: readonly string[], handle: DbHandle) {
  if (!wordIds.length) return new Map<string, unknown>()
  const approved = eq(wordRevisions.status, 'approved')
  const rows = await handle
    .selectDistinctOn([wordRevisions.wordId], {
      wordId: wordRevisions.wordId,
      payload: revisionContentModules.payload,
    })
    .from(wordRevisions)
    .leftJoin(
      revisionContentModules,
      and(eq(revisionContentModules.wordRevisionId, wordRevisions.id), pronunciationModuleFilter),
    )
    .where(
      and(
        inArray(wordRevisions.wordId, [...wordIds]),
        or(approved, isNotNull(revisionContentModules.id)),
      ),
    )
    .orderBy(
      wordRevisions.wordId,
      desc(approved),
      desc(wordRevisions.createdAt),
      desc(wordRevisions.revisionNumber),
      wordRevisions.id,
      revisionContentModules.position,
    )
  return new Map<string, unknown>(rows.map(({ wordId, payload }) => [wordId, payload]))
}

export function pronunciationSlot(accent: TtsAccentRequirement) {
  return accent === 'american' ? 'word.pronunciation.us' : 'word.pronunciation.uk'
}

export function pronunciationAccent(slotKey: string): TtsAccentRequirement | null {
  if (slotKey === 'word.pronunciation.us') return 'american'
  if (slotKey === 'word.pronunciation.uk') return 'british'
  return null
}

export async function lockPronunciationWords(wordIds: string[], tx: Pick<DbTransaction, 'select'>) {
  if (!wordIds.length) return []
  return tx
    .select({ id: words.id, lemma: words.lemma, archivedAt: words.archivedAt })
    .from(words)
    .where(inArray(words.id, wordIds))
    .orderBy(words.id)
    .for('no key update')
}

export async function loadCurrentPronunciations(wordIds: string[], handle: DbHandle) {
  if (!wordIds.length) return []
  return handle
    .select({
      binding: wordPronunciationBindings,
      asset: audioAssets,
    })
    .from(wordPronunciationBindings)
    .innerJoin(audioAssets, eq(audioAssets.id, wordPronunciationBindings.audioAssetId))
    .where(
      and(
        inArray(wordPronunciationBindings.wordId, wordIds),
        inArray(wordPronunciationBindings.status, ['active', 'stale']),
      ),
    )
}

export async function appendWordPronunciation(
  tx: Pick<DbTransaction, 'insert' | 'update'>,
  current: typeof wordPronunciationBindings.$inferSelect | undefined,
  values: Pick<
    typeof wordPronunciationBindings.$inferInsert,
    'wordId' | 'accent' | 'sourceTextHash' | 'audioAssetId' | 'readingKey' | 'phonetic'
  > &
    ({ boundByTtsJobItemId: string } | { boundByTtsImportItemId: string }),
) {
  if (current) {
    await tx
      .update(wordPronunciationBindings)
      .set({ status: 'superseded' })
      .where(eq(wordPronunciationBindings.id, current.id))
  }
  await tx.insert(wordPronunciationBindings).values({
    ...values,
    bindingVersion: (current?.bindingVersion ?? 0) + 1,
  })
}
