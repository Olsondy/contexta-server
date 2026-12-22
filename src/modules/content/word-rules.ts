/**
 * 词条领域纯规则，不依赖数据库与运行时环境。
 */

/** 归一化 lemma：去首尾空白、转小写、内部空白合并为单个空格。 */
/** Shared by manual word creation and words registered from an approved scheme. */
export const MAX_LEMMA_LENGTH = 120

/** Room for a pasted list of words in a list search. */
export const MAX_WORD_SEARCH_LENGTH = 4000

export function normalizeLemma(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ')
}

/**
 * A search for several words at once: entries separated by commas, enumeration commas, semicolons
 * or line breaks. Spaces stay inside an entry, since a lemma can be a phrase.
 */
export function splitLemmaList(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，、;；\n]+/u)
        .map(normalizeLemma)
        .filter(Boolean),
    ),
  ]
}

/**
 * The same search over words already in memory: one entry matches every lemma containing it,
 * several entries match exactly those words.
 */
export function matchesWordSearch(lemma: string, lemmas: readonly string[]): boolean {
  const normalized = normalizeLemma(lemma)
  return lemmas.length > 1 ? lemmas.includes(normalized) : normalized.includes(lemmas[0] ?? '')
}

/** 转义 LIKE 通配符，配合 PostgreSQL 默认反斜杠转义使用。 */
export function escapeLike(value: string): string {
  return value.replace(/[%_\\]/g, (character) => `\\${character}`)
}
