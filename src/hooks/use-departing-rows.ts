import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** Matches --duration-reveal-exit, --duration-reveal and --ease-out; WAAPI cannot read CSS variables. */
const EXIT_MS = 220
const SHIFT_MS = 320
const SHIFT_EASING = 'cubic-bezier(0.23, 1, 0.32, 1)'

export type Departure<T> = {
  ids: ReadonlySet<string>
  /** The rows on screen when the rows started to leave. */
  rows: readonly T[]
  /** The fade is over and the gap may close. */
  faded: boolean
}

/** Which rows to draw, and which of them are leaving, while a departure and a refresh overlap. */
export function resolveDepartingRows<T>(
  rows: readonly T[],
  departure: Departure<T> | null,
  idOf: (row: T) => string,
): { visible: readonly T[]; leaving: ReadonlySet<string> } {
  if (!departure) return { visible: rows, leaving: new Set() }
  // Refreshed rows wait for the fade; afterwards they are the truth.
  if (!departure.faded) return { visible: departure.rows, leaving: departure.ids }
  if (rows !== departure.rows) return { visible: rows, leaving: new Set() }
  const remaining = rows.filter((row) => !departure.ids.has(idOf(row)))
  // With nothing left, keep the faded rows so an empty state does not flash before the refresh.
  return remaining.length > 0
    ? { visible: remaining, leaving: new Set() }
    : { visible: rows, leaving: departure.ids }
}

/**
 * Lets handled table rows fade before the rows below slide into the gap. Call `depart` only after
 * the server confirmed the change. Table rows need `data-row-id` and `data-leaving`.
 */
export function useDepartingRows<T>(rows: readonly T[], idOf: (row: T) => string) {
  const bodyRef = useRef<HTMLTableSectionElement>(null)
  const topsRef = useRef<Map<string, number> | null>(null)
  const [departure, setDeparture] = useState<Departure<T> | null>(null)

  useEffect(() => {
    if (!departure || departure.faded) return
    const timer = setTimeout(() => {
      topsRef.current = new Map(
        rowElements(bodyRef.current).map((row) => [
          row.dataset.rowId ?? '',
          row.getBoundingClientRect().top,
        ]),
      )
      setDeparture({ ...departure, faded: true })
    }, EXIT_MS)
    return () => clearTimeout(timer)
  }, [departure])

  useLayoutEffect(() => {
    const tops = topsRef.current
    topsRef.current = null
    if (!departure?.faded || !tops) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Read every position before animating so the browser lays the table out once.
    const shifts = rowElements(bodyRef.current).flatMap((row) => {
      const before = tops.get(row.dataset.rowId ?? '')
      const shift = before === undefined ? 0 : before - row.getBoundingClientRect().top
      return shift === 0 ? [] : [{ row, shift }]
    })
    for (const { row, shift } of shifts) {
      row.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], {
        duration: SHIFT_MS,
        easing: SHIFT_EASING,
      })
    }
  }, [departure])

  return {
    ...resolveDepartingRows(rows, departure, idOf),
    bodyRef,
    depart: (ids: readonly string[]) => setDeparture({ ids: new Set(ids), rows, faded: false }),
  }
}

function rowElements(body: HTMLTableSectionElement | null) {
  return body ? [...body.querySelectorAll<HTMLTableRowElement>(':scope > tr[data-row-id]')] : []
}
