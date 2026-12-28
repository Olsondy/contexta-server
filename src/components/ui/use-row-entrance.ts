import { type Ref, useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'

/** Matches --duration-content and --ease-out; WAAPI cannot read CSS variables. */
const ENTER = {
  duration: 420,
  easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
  fill: 'backwards',
} as const
/** Later rows follow ever more closely; past the last step rows arrive together. */
const DELAYS = [0, 40, 75, 105, 130, 150, 165]

const subscribe = () => () => {}

/**
 * Plays an entrance for rows that are new to this table body. Rows already on screen keep still when
 * data refreshes or the order changes. Server-rendered rows are covered by the page entrance.
 */
export function useRowEntrance(ref: Ref<HTMLTableSectionElement> | undefined) {
  const bodyRef = useRef<HTMLTableSectionElement | null>(null)
  const seenRef = useRef<WeakSet<Element> | null>(null)
  const hydrating = useSyncExternalStore(
    subscribe,
    () => false,
    () => true,
  )

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const first = !seenRef.current
    const seen = seenRef.current ?? new WeakSet<Element>()
    seenRef.current = seen
    const added = [...body.children].filter((row) => !seen.has(row))
    for (const row of added) seen.add(row)
    if (
      (first && hydrating) ||
      added.length === 0 ||
      body.closest('[role="status"]') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return
    added
      .filter((row) => !row.querySelector(':scope > td[colspan]'))
      .forEach((row, index) => {
        // `translate` leaves `transform` free for rows that also have layout motion.
        row.animate(
          [
            { opacity: 0, translate: '0 14px' },
            { opacity: 1, translate: '0 0' },
          ],
          {
            ...ENTER,
            delay: DELAYS[Math.min(index, DELAYS.length - 1)],
          },
        )
      })
  })

  return useCallback(
    (node: HTMLTableSectionElement | null) => {
      bodyRef.current = node
      if (typeof ref === 'function') return ref(node)
      if (ref) ref.current = node
    },
    [ref],
  )
}
