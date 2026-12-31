import 'server-only'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '@/db/client'
import {
  audioAssets,
  contentThemes,
  learningPurposes,
  revisionContentModules,
  wordbooks,
  wordbookWords,
  wordRevisions,
  words,
} from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
import { loadTtsDeliveryOverview } from '@/modules/content/tts/delivery-readiness'
import {
  pronunciationModuleFilter,
  pronunciationReading,
} from '@/modules/content/tts/word-pronunciation'
import { selectRevisions, selectScopedWordIds } from '@/modules/content-transfer/selection'
import { getResourceStorageProvider } from '@/modules/object-storage'
import {
  type ExportBookOption,
  type ExportEstimate,
  type ExportSelection,
  exportStatuses,
} from './contracts'

// The index repeats module content in its normalized rows and adds record fields. Four real
// packages of 240 to 968 revisions had 2.52 to 2.58 index bytes per byte of module text.
const indexBytesPerModuleByte = 2.6

export class ExportSelectionUnavailable extends Error {}

export async function exportBookOptions(): Promise<ExportBookOption[]> {
  const [books, rows] = await Promise.all([
    db
      .select({
        id: wordbooks.id,
        name: wordbooks.name,
        purpose: learningPurposes.name,
        theme: contentThemes.name,
      })
      .from(wordbooks)
      .innerJoin(learningPurposes, eq(wordbooks.purposeId, learningPurposes.id))
      .innerJoin(contentThemes, eq(wordbooks.themeId, contentThemes.id))
      .where(isNull(wordbooks.archivedAt))
      .orderBy(asc(learningPurposes.name), asc(wordbooks.name), asc(wordbooks.id)),
    db
      .select({
        bookId: wordbookWords.wordbookId,
        mask: sql<number>`bit_or(case ${wordRevisions.status}
        when 'approved' then 1 when 'in_review' then 2 when 'draft' then 4 end)`,
      })
      .from(wordbookWords)
      .innerJoin(wordbooks, eq(wordbookWords.wordbookId, wordbooks.id))
      .innerJoin(words, eq(wordbookWords.wordId, words.id))
      .innerJoin(
        wordRevisions,
        and(
          eq(wordRevisions.wordId, words.id),
          eq(wordRevisions.purposeId, wordbooks.purposeId),
          eq(wordRevisions.themeId, wordbooks.themeId),
        ),
      )
      .where(
        and(
          isNull(wordbookWords.archivedAt),
          isNull(wordbooks.archivedAt),
          isNull(words.archivedAt),
          inArray(wordRevisions.status, [...exportStatuses]),
        ),
      )
      .groupBy(wordbookWords.wordbookId, wordbookWords.wordId),
  ])
  const counts = new Map<string, Map<number, number>>()
  for (const { bookId, mask } of rows) {
    const byMask = counts.get(bookId) ?? new Map<number, number>()
    byMask.set(mask, (byMask.get(mask) ?? 0) + 1)
    counts.set(bookId, byMask)
  }
  return books.map((book) => ({
    ...book,
    wordCountByStatusMask: [...(counts.get(book.id) ?? [])].map(([mask, count]) => ({
      mask,
      count,
    })),
  }))
}

export async function estimateExport(selection: ExportSelection): Promise<ExportEstimate> {
  const snapshot = await db.transaction(
    async (tx) => {
      const ids = [...new Set(selection.wordbookIds)]
      const books = await tx
        .select({
          id: wordbooks.id,
          code: wordbooks.code,
          name: wordbooks.name,
          purposeId: wordbooks.purposeId,
          themeId: wordbooks.themeId,
        })
        .from(wordbooks)
        .where(and(inArray(wordbooks.id, ids), isNull(wordbooks.archivedAt)))
      if (books.length !== ids.length)
        throw new ExportSelectionUnavailable('所选词本已变更，请重新选择。')
      const codes = books.map((book) => book.code)
      const wordIds = await selectScopedWordIds(tx, { wordbookCodes: codes })
      const revisions = await selectRevisions(tx, wordIds, selection.statuses, codes)
      const byScope = new Set(revisions.map((r) => `${r.wordId}:${r.purposeId}:${r.themeId}`))
      const byBook = new Map(books.map((book) => [book.id, { ...book, wordCount: 0 }]))
      if (wordIds.length > 0) {
        const members = await tx
          .select({ wordbookId: wordbookWords.wordbookId, wordId: wordbookWords.wordId })
          .from(wordbookWords)
          .where(
            and(
              inArray(wordbookWords.wordbookId, ids),
              inArray(wordbookWords.wordId, wordIds),
              isNull(wordbookWords.archivedAt),
            ),
          )
        for (const member of members) {
          const book = byBook.get(member.wordbookId)
          if (book && byScope.has(`${member.wordId}:${book.purposeId}:${book.themeId}`))
            book.wordCount += 1
        }
      }
      const revisionIds = revisions.map((r) => r.id)
      const [size] =
        revisionIds.length > 0
          ? await tx
              .select({
                moduleBytes:
                  sql<number>`coalesce(sum(octet_length(${revisionContentModules.payload}::text)), 0)`.mapWith(
                    Number,
                  ),
              })
              .from(revisionContentModules)
              .where(inArray(revisionContentModules.wordRevisionId, revisionIds))
          : []
      const audio =
        selection.audioSlots.length && revisionIds.length
          ? await audioEstimate(tx, revisions, selection.audioSlots)
          : null
      return {
        books: ids.flatMap((id) => {
          const book = byBook.get(id)
          return book ? [{ id, code: book.code, name: book.name, wordCount: book.wordCount }] : []
        }),
        wordCount: new Set(revisions.map((r) => r.wordId)).size,
        indexBytes: Math.round((size?.moduleBytes ?? 0) * indexBytesPerModuleByte),
        audio,
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
  const { audio, ...content } = snapshot
  const estimate = { ...content, estimatedBytes: content.indexBytes }
  if (!audio) return { ...estimate, audioCount: 0, missingAudio: [] }

  // Listing-level check: packing reads every file and reports the ones it cannot find.
  for (const asset of audio.assets) {
    estimate.estimatedBytes +=
      asset.mimeType === 'audio/wav'
        ? asset.durationMs * 6
        : Math.min(asset.byteSize, asset.durationMs * 6)
  }
  return {
    ...estimate,
    audioCount: audio.items.filter((item) => item.assetId).length,
    missingAudio: audio.items
      .filter((item) => !item.assetId)
      .map(({ key, word, slot }) => ({ key, word, slot })),
  }
}

async function audioEstimate(
  tx: DbHandle,
  revisions: Array<{ id: string; wordId: string }>,
  slots: ExportSelection['audioSlots'],
) {
  const revisionIds = revisions.map((revision) => revision.id)
  const lemmas = await tx
    .select({ id: words.id, lemma: words.lemma })
    .from(words)
    .where(inArray(words.id, [...new Set(revisions.map((revision) => revision.wordId))]))
  const byWord = new Map(lemmas.map((word) => [word.id, word.lemma]))
  const byRevision = new Map(revisions.map((r) => [r.id, byWord.get(r.wordId) ?? r.wordId]))
  const storage = await getResourceStorageProvider('content', tx)
  const [overview, pronunciations] = await Promise.all([
    loadTtsDeliveryOverview(revisionIds, tx, storage),
    tx
      .select({
        revisionId: revisionContentModules.wordRevisionId,
        payload: revisionContentModules.payload,
      })
      .from(revisionContentModules)
      .where(
        and(inArray(revisionContentModules.wordRevisionId, revisionIds), pronunciationModuleFilter),
      ),
  ])
  const readings = new Map(pronunciations.map((row) => [row.revisionId, row.payload]))
  const wordByRevision = new Map(revisions.map((revision) => [revision.id, revision.wordId]))
  const items = new Map<
    string,
    {
      key: string
      word: string
      slot: ExportSelection['audioSlots'][number]
      assetId: string | null
    }
  >()
  for (const [id, entry] of overview) {
    for (const clip of entry.items) {
      if (!slots.includes(clip.slotKey)) continue
      const pronunciation =
        clip.slotKey === 'word.pronunciation.us' || clip.slotKey === 'word.pronunciation.uk'
      const key = pronunciation
        ? `${wordByRevision.get(id)}:${clip.slotKey}:${pronunciationReading(readings.get(id), clip.accent).readingKey}`
        : `${id}:${clip.slotInstanceKey}`
      items.set(key, {
        key,
        word: byRevision.get(id) ?? id,
        slot: clip.slotKey,
        assetId: clip.reason ? null : clip.audioAssetId,
      })
    }
  }
  const ids = [
    ...new Set([...items.values()].flatMap((item) => (item.assetId ? [item.assetId] : []))),
  ]
  const assets = ids.length
    ? await tx.select().from(audioAssets).where(inArray(audioAssets.id, ids))
    : []
  return {
    assets,
    items: [...items.values()],
  }
}
