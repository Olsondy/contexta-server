/**
 * A purpose and theme pair: which set of content something belongs to. Content is versioned per
 * word, learning purpose and theme, so the pair is what tells two sets apart (ADR 0091, ADR 0113).
 */
export type ContentScope = {
  purposeName: string
  /** Null only for records made before content was scoped by theme. */
  themeName: string | null
}

/** Distinct pairs in first-seen order; the same purpose with two themes stays two pairs. */
export function uniqueContentScopes(scopes: readonly ContentScope[]): ContentScope[] {
  const seen = new Map<string, ContentScope>()
  for (const scope of scopes) {
    const key = `${scope.purposeName}\u0000${scope.themeName ?? ''}`
    if (!seen.has(key))
      seen.set(key, { purposeName: scope.purposeName, themeName: scope.themeName })
  }
  return [...seen.values()]
}

/** "雅思语境 · 数据与趋势"; the purpose alone when the theme is unknown. */
export function contentScopeLabel(scope: ContentScope): string {
  return scope.themeName ? `${scope.purposeName} · ${scope.themeName}` : scope.purposeName
}

/** Every pair written out, for places with room such as a drawer header. */
export function contentScopeText(scopes: readonly ContentScope[]): string {
  return uniqueContentScopes(scopes).map(contentScopeLabel).join('、')
}
