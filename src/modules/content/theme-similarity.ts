export function normalizeThemeName(name: string) {
  return name.normalize('NFKC').trim().toLocaleLowerCase('en-US').replace(/\s+/gu, ' ')
}

export const SIMILAR_THEME_DICE_THRESHOLD = 0.5

function bigrams(value: string) {
  const chars = Array.from(value.replace(/\s/gu, ''))
  return chars.slice(1).map((char, index) => `${chars[index]}${char}`)
}

function dice(left: string, right: string) {
  const a = bigrams(left)
  const b = bigrams(right)
  if (!a.length || !b.length) return 0
  const remaining = [...b]
  let matches = 0
  for (const pair of a) {
    const index = remaining.indexOf(pair)
    if (index >= 0) {
      matches += 1
      remaining.splice(index, 1)
    }
  }
  return (2 * matches) / (a.length + b.length)
}

export function findSimilarThemes<T extends { id: string; name: string; archived: boolean }>(
  query: string,
  themes: readonly T[],
  excludeId?: string,
): T[] {
  const normalized = normalizeThemeName(query)
  if (!normalized) return []
  // Spaces carry no meaning in a theme name, so containment ignores them like the bigrams do.
  const compact = normalized.replace(/\s/gu, '')
  return themes
    .flatMap((theme) => {
      const name = normalizeThemeName(theme.name)
      if (theme.id === excludeId || name === normalized) return []
      const score = dice(normalized, name)
      const compactName = name.replace(/\s/gu, '')
      return compactName.includes(compact) ||
        compact.includes(compactName) ||
        score >= SIMILAR_THEME_DICE_THRESHOLD
        ? [{ theme, score }]
        : []
    })
    .sort((a, b) => Number(a.theme.archived) - Number(b.theme.archived) || b.score - a.score)
    .map(({ theme }) => theme)
}
