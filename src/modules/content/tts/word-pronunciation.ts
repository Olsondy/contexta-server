import { and, eq, inArray } from 'drizzle-orm'
import { audioAssets, wordPronunciationBindings, words } from '@/db/schema'
import type { DbHandle, DbTransaction } from '@/modules/audit/service'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'

export function pronunciationSlot(accent: TtsAccentRequirement) {
  return accent === 'american' ? 'word.pronunciation.us' : 'word.pronunciation.uk'
}

export function pronunciationAccent(slotKey: string): TtsAccentRequirement | null {
  if (slotKey === 'word.pronunciation.us') return 'american'
  if (slotKey === 'word.pronunciation.uk') return 'british'
  return null
}

export async function lockPronunciationWords(wordIds: string[], tx: DbTransaction) {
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
  tx: DbTransaction,
  current: typeof wordPronunciationBindings.$inferSelect | undefined,
  values: Pick<
    typeof wordPronunciationBindings.$inferInsert,
    'wordId' | 'accent' | 'sourceTextHash' | 'audioAssetId'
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
