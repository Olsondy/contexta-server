import type { WordListItem } from '@/modules/content/service'

/**
 * The content list selection: each chosen word, with the content lines (revisions) chosen inside
 * it. A word without content can be chosen on its own and holds no lines.
 */
export type ContentLineSelection = Readonly<Record<string, readonly string[]>>

/** The lines of a word that can be chosen: its listed content that has text. */
export function contentLineIds(item: Pick<WordListItem, 'purposes'>): string[] {
  return item.purposes.filter((content) => content.hasContent).map((content) => content.revisionId)
}

/** Choosing a word takes all its lines; clearing it drops the word. */
export function selectWord(
  selection: ContentLineSelection,
  wordId: string,
  lineIds: readonly string[],
  checked: boolean,
): ContentLineSelection {
  if (checked) return { ...selection, [wordId]: [...lineIds] }
  const { [wordId]: _removed, ...rest } = selection
  return rest
}

/** Choosing a line of an unchosen word chooses the word with only that line. */
export function selectLine(
  selection: ContentLineSelection,
  wordId: string,
  lineId: string,
  checked: boolean,
): ContentLineSelection {
  const current = selection[wordId] ?? []
  if (checked) {
    return current.includes(lineId) ? selection : { ...selection, [wordId]: [...current, lineId] }
  }
  const remaining = current.filter((id) => id !== lineId)
  return remaining.length > 0
    ? { ...selection, [wordId]: remaining }
    : selectWord(selection, wordId, [], false)
}

export function wordSelectionState(
  selection: ContentLineSelection,
  wordId: string,
  lineIds: readonly string[],
): { checked: boolean; indeterminate: boolean } {
  const chosen = selection[wordId]
  if (!chosen) return { checked: false, indeterminate: false }
  const all = lineIds.every((id) => chosen.includes(id))
  return { checked: all, indeterminate: !all }
}

/**
 * Keeps the selection within the listed, unarchived words and their current lines. A word whose
 * chosen lines all left the list is dropped, so it never stays chosen with nothing in it.
 */
export function pruneSelection(
  selection: ContentLineSelection,
  items: readonly Pick<WordListItem, 'id' | 'archivedAt' | 'purposes'>[],
): ContentLineSelection {
  let changed = false
  const next: Record<string, string[]> = {}
  for (const item of items) {
    const chosen = selection[item.id]
    if (!chosen || item.archivedAt) continue
    const lines = new Set(contentLineIds(item))
    const kept = chosen.filter((id) => lines.has(id))
    if (kept.length !== chosen.length) changed = true
    if (kept.length === 0 && chosen.length > 0) continue
    next[item.id] = kept
  }
  if (!changed && Object.keys(next).length === Object.keys(selection).length) return selection
  return next
}
