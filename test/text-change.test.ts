import { expect, it } from 'vitest'
import { textChange } from '@/lib/text-change'

it.each([
  ['a temporary event', 'a temporary neighborhood event', '', 'neighborhood '],
  ['spend on child care', 'spending on child care', 'spend', 'spending'],
  ['一项临时活动', '一项临时的社区活动', '', '的社区'],
  ['the the end', 'the end', 'the ', ''],
])('isolates the edited words of %s', (from, to, removed, added) => {
  const change = textChange(from, to)
  expect(change.removed.trim()).toBe(removed.trim())
  expect(change.added).toBe(added)
  expect(change.before + change.removed + change.after).toBe(from)
  expect(change.before + change.added + change.after).toBe(to)
})
