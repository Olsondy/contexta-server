/** Text presentation only: never delays transport, persistence, or business settlement. */
export function createAgentTextReveal() {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  let text = ''
  let ends: number[] = []
  let position = 0

  return {
    update(next: string, immediate = false) {
      if (next !== text) {
        // A corrected response is authoritative; do not animate deleting an old answer.
        const replaced = !next.startsWith(text)
        text = next
        ends = Array.from(segmenter.segment(text), (part) => part.index + part.segment.length)
        if (replaced) position = ends.length
      }
      if (immediate) position = ends.length
    },
    advance(milliseconds: number) {
      // About 60 characters/s for short replies; a large burst catches up in 2.5s.
      position = Math.min(
        ends.length,
        position + (Math.max(60, ends.length / 2.5) * Math.max(0, milliseconds)) / 1000,
      )
    },
    get text() {
      return text.slice(0, ends[Math.floor(position) - 1] ?? 0)
    },
    get pending() {
      return position < ends.length
    },
  }
}
