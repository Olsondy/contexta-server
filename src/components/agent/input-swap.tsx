'use client'

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'

const LEAVE_MS = 220

/**
 * Trades the composer and the question card in place: the old one sinks while the new one rises.
 * Switching to another Conversation (`scope`) swaps at once.
 */
export function InputSwap({
  slotKey,
  scope,
  children,
}: {
  slotKey: string
  scope?: string
  children: ReactNode
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const height = useRef<number | undefined>(undefined)
  const previous = useRef({ slotKey, scope, children })
  const [current, setCurrent] = useState<{
    slotKey: string
    scope?: string
    leaving: { key: string; node: ReactNode } | null
    arrived: boolean
  }>({ slotKey, scope, leaving: null, arrived: false })

  if (current.slotKey !== slotKey || current.scope !== scope) {
    const swapped = current.slotKey !== slotKey && current.scope === scope
    setCurrent({
      slotKey,
      scope,
      leaving: swapped ? { key: previous.current.slotKey, node: previous.current.children } : null,
      arrived: swapped,
    })
  }

  useEffect(() => {
    previous.current = { slotKey, scope, children }
  })

  useEffect(() => {
    if (!current.leaving) return
    const timer = setTimeout(() => setCurrent((value) => ({ ...value, leaving: null })), LEAVE_MS)
    return () => clearTimeout(timer)
  }, [current.leaving])

  const { arrived } = current
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a swap animates the height
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || !arrived || height.current === undefined) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = container.offsetHeight
    if (to === height.current) return
    const animation = container.animate(
      [{ height: `${height.current}px` }, { height: `${to}px` }],
      { duration: 340, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    )
    return () => animation.cancel()
  }, [slotKey])

  useLayoutEffect(() => {
    height.current = containerRef.current?.offsetHeight
  })

  return (
    <div ref={containerRef} className="relative flex items-end">
      {current.leaving && current.leaving.key !== slotKey ? (
        <div
          key={current.leaving.key}
          inert
          className="absolute inset-x-0 bottom-0 animate-out fade-out-0 fill-mode-forwards duration-(--duration-reveal-exit) ease-in motion-safe:slide-out-to-bottom-6"
        >
          {current.leaving.node}
        </div>
      ) : null}
      <div
        key={slotKey}
        className={
          arrived
            ? 'w-full min-w-0 animate-in fade-in-0 duration-(--duration-reveal) ease-(--ease-out) motion-safe:slide-in-from-bottom-8'
            : 'w-full min-w-0'
        }
      >
        {children}
      </div>
    </div>
  )
}
