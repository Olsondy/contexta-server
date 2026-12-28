import { describe, expect, it } from 'vitest'
import { resolveDepartingRows } from '@/hooks/use-departing-rows'

const idOf = (row: { id: string }) => row.id
const row = (id: string) => ({ id })
const ids = (rows: readonly { id: string }[]) => rows.map(idOf)

describe('departing rows', () => {
  const before = [row('a'), row('b'), row('c')]
  const refreshed = [row('a'), row('c'), row('d')]

  it('keeps the handled row while it fades, even when the refresh arrives early', () => {
    const departure = { ids: new Set(['b']), rows: before, faded: false }
    const result = resolveDepartingRows(refreshed, departure, idOf)
    expect(ids(result.visible)).toEqual(['a', 'b', 'c'])
    expect([...result.leaving]).toEqual(['b'])
  })

  it('closes the gap after the fade without waiting for the refresh', () => {
    const departure = { ids: new Set(['b']), rows: before, faded: true }
    const result = resolveDepartingRows(before, departure, idOf)
    expect(ids(result.visible)).toEqual(['a', 'c'])
    expect(result.leaving.size).toBe(0)
  })

  it('shows refreshed rows as they are, including a handled row that came back', () => {
    const departure = { ids: new Set(['b']), rows: before, faded: true }
    const back = [row('b')]
    expect(resolveDepartingRows(refreshed, departure, idOf).visible).toBe(refreshed)
    expect(resolveDepartingRows(back, departure, idOf).visible).toBe(back)
  })

  it('keeps a fully handled page faded until the refresh instead of flashing an empty state', () => {
    const departure = { ids: new Set(['a', 'b', 'c']), rows: before, faded: true }
    const waiting = resolveDepartingRows(before, departure, idOf)
    expect(ids(waiting.visible)).toEqual(['a', 'b', 'c'])
    expect(waiting.leaving.size).toBe(3)
    expect(resolveDepartingRows([], departure, idOf).visible).toEqual([])
  })
})
