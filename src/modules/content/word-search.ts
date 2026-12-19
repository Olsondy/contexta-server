import { ilike, inArray, type SQL } from 'drizzle-orm'
import { words } from '@/db/schema'
import { escapeLike, splitLemmaList } from '@/modules/content/word-rules'

/**
 * The word search of the admin lists: one entry finds every lemma containing it, several entries
 * (see splitLemmaList) find exactly those words, so they can be selected together.
 */
export function wordSearchCondition(raw: string | undefined): SQL | undefined {
  const lemmas = splitLemmaList(raw ?? '')
  if (lemmas.length > 1) return inArray(words.normalizedLemma, lemmas)
  const [lemma] = lemmas
  return lemma ? ilike(words.normalizedLemma, `%${escapeLike(lemma)}%`) : undefined
}
