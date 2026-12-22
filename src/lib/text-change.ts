export type TextChange = { before: string; removed: string; added: string; after: string }

// Whole English words, single Chinese characters: a change never splits a word.
const tokens = (text: string) => text.match(/\p{Script=Han}|\s+|[^\s\p{Script=Han}]+/gu) ?? []

/** The one span that differs between two texts, between their shared beginning and end. */
export function textChange(from: string, to: string): TextChange {
  const a = tokens(from)
  const b = tokens(to)
  const shortest = Math.min(a.length, b.length)
  let start = 0
  while (start < shortest && a[start] === b[start]) start += 1
  let end = 0
  while (end < shortest - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  return {
    before: a.slice(0, start).join(''),
    removed: a.slice(start, a.length - end).join(''),
    added: b.slice(start, b.length - end).join(''),
    after: a.slice(a.length - end).join(''),
  }
}
