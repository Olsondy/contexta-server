export type ReadingSegment = { type: 'text' | 'target'; text: string }

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Splits text into plain and target segments by whole-word, case-insensitive matches, keeping
 * the text as written: "Rent" at the start of a sentence is a target, "air" inside "chair" is not.
 * Returns null when no target occurs, so each caller decides whether that is an error.
 */
export function highlightTargets(
  text: string,
  targets: readonly string[],
): ReadingSegment[] | null {
  const usableTargets = [...new Set(targets.filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  )
  if (usableTargets.length === 0) return null
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}])(?:${usableTargets.map(escapeRegExp).join('|')})(?![\\p{L}\\p{M}\\p{N}])`,
    'giu',
  )
  const segments: ReadingSegment[] = []
  let offset = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > offset) segments.push({ type: 'text', text: text.slice(offset, match.index) })
    segments.push({ type: 'target', text: match[0] })
    offset = match.index + match[0].length
  }
  if (segments.length === 0) return null
  if (offset < text.length) segments.push({ type: 'text', text: text.slice(offset) })
  return segments
}
