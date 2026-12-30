import { and, asc, desc, eq, exists, inArray, isNull, sql } from 'drizzle-orm'
import { wordbooks, wordbookWords, wordRevisions, words } from '@/db/schema'
import type { DbHandle } from '@/modules/audit/service'
export class ContentExportSelectionError extends Error {}

export type RevisionStatus = (typeof wordRevisions.$inferSelect)['status']
export const REVISION_STATUSES: readonly RevisionStatus[] = ['draft', 'in_review', 'approved']
export const DEFAULT_EXPORT_STATUSES: readonly RevisionStatus[] = ['in_review', 'approved']

export async function selectScopedWordIds(
  db: DbHandle,
  input: { wordbookCodes?: string[]; lemmas?: string[] },
): Promise<string[]> {
  const codes = input.wordbookCodes ?? []
  const lemmas = (input.lemmas ?? []).map((lemma) => lemma.trim().toLowerCase())
  if (codes.length === 0 && lemmas.length === 0) {
    const rows = await db.select({ id: words.id }).from(words).where(isNull(words.archivedAt))
    return rows.map((row) => row.id)
  }
  const ids = new Set<string>()
  if (codes.length > 0) {
    const books = await db
      .select({ id: wordbooks.id, code: wordbooks.code })
      .from(wordbooks)
      .where(inArray(wordbooks.code, codes))
    const missing = codes.filter((code) => !books.some((book) => book.code === code))
    if (missing.length > 0)
      throw new ContentExportSelectionError(`找不到词本：${missing.join(', ')}`)
    const members = await db
      .select({ wordId: wordbookWords.wordId })
      .from(wordbookWords)
      .innerJoin(words, eq(words.id, wordbookWords.wordId))
      .where(
        and(
          inArray(
            wordbookWords.wordbookId,
            books.map((book) => book.id),
          ),
          isNull(wordbookWords.archivedAt),
          isNull(words.archivedAt),
        ),
      )
    for (const member of members) ids.add(member.wordId)
  }
  if (lemmas.length > 0) {
    const rows = await db
      .select({ id: words.id, normalizedLemma: words.normalizedLemma })
      .from(words)
      .where(and(inArray(words.normalizedLemma, lemmas), isNull(words.archivedAt)))
    const missing = lemmas.filter((lemma) => !rows.some((row) => row.normalizedLemma === lemma))
    if (missing.length > 0)
      throw new ContentExportSelectionError(`找不到词条：${missing.join(', ')}`)
    if (codes.length > 0) {
      const selected = new Set(rows.map((row) => row.id))
      return [...ids].filter((id) => selected.has(id))
    }
    for (const row of rows) ids.add(row.id)
  }
  return [...ids]
}

/** Latest revision per (word, purpose, theme) among the exported statuses. */
export async function selectRevisions(
  db: DbHandle,
  wordIds: string[],
  statuses: readonly RevisionStatus[],
  wordbookCodes: string[] = [],
) {
  if (wordIds.length === 0) return []
  const rows = await db
    .select()
    .from(wordRevisions)
    .where(
      and(
        inArray(wordRevisions.wordId, wordIds),
        inArray(wordRevisions.status, [...statuses]),
        // Membership and ownership must match together. A global union of selected books'
        // purposes/themes would leak another book's line for non-member words.
        wordbookCodes.length > 0
          ? exists(
              db
                .select({ one: sql`1` })
                .from(wordbookWords)
                .innerJoin(wordbooks, eq(wordbooks.id, wordbookWords.wordbookId))
                .where(
                  and(
                    eq(wordbookWords.wordId, wordRevisions.wordId),
                    eq(wordbooks.purposeId, wordRevisions.purposeId),
                    eq(wordbooks.themeId, wordRevisions.themeId),
                    inArray(wordbooks.code, wordbookCodes),
                    isNull(wordbookWords.archivedAt),
                    isNull(wordbooks.archivedAt),
                  ),
                ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(wordRevisions.wordId), desc(wordRevisions.revisionNumber))
  const latest = new Map<string, (typeof rows)[number]>()
  for (const row of rows) {
    const key = `${row.wordId}:${row.purposeId}:${row.themeId}`
    if (!latest.has(key)) latest.set(key, row)
  }
  return [...latest.values()].sort((left, right) => left.revisionNumber - right.revisionNumber)
}
