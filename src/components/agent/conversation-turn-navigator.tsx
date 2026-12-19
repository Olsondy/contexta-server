'use client'

import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from 'react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'

export type ConversationTurnNavigationItem = {
  id: string
  text: string
}

export function conversationTurnAnchorId(messageId: string) {
  return `conversation-turn-${messageId}`
}

export function conversationTurnPreview(text: string, maxLength = 44) {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength).trimEnd()}…`
}

export function conversationTurnMarkerScale(index: number, previewedIndex: number | null) {
  if (previewedIndex === null) return 0.2857
  const distance = Math.abs(index - previewedIndex)
  if (distance === 0) return 1
  if (distance === 1) return 0.7
  if (distance === 2) return 0.46
  return 0.2857
}

function nearestTurnIndex(element: HTMLButtonElement, clientY: number) {
  const markers = element.querySelectorAll<HTMLElement>('[data-turn-index]')
  let nearestIndex = 0
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const marker of markers) {
    const bounds = marker.getBoundingClientRect()
    const distance = Math.abs(clientY - (bounds.top + bounds.bottom) / 2)
    if (distance >= nearestDistance) continue
    nearestDistance = distance
    nearestIndex = Number(marker.dataset.turnIndex ?? 0)
  }
  return nearestIndex
}

export function ConversationTurnNavigator({
  turns,
  scrollContainerRef,
  onNavigate,
}: {
  turns: ConversationTurnNavigationItem[]
  scrollContainerRef: RefObject<HTMLDivElement | null>
  onNavigate?: () => void
}) {
  const [activeTurnId, setActiveTurnId] = useState(turns[0]?.id)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const [keyboardIndex, setKeyboardIndex] = useState(0)
  const [railFocused, setRailFocused] = useState(false)
  const activeIndex = Math.max(
    0,
    turns.findIndex((turn) => turn.id === activeTurnId),
  )
  const previewedIndex = hoveredIndex ?? (railFocused ? keyboardIndex : null)

  useEffect(() => {
    if (!turns.some((turn) => turn.id === activeTurnId)) setActiveTurnId(turns[0]?.id)
  }, [activeTurnId, turns])

  useEffect(() => {
    setHoveredIndex(null)
    setKeyboardIndex((current) =>
      railFocused ? Math.min(current, Math.max(0, turns.length - 1)) : activeIndex,
    )
  }, [activeIndex, railFocused, turns.length])

  useEffect(() => {
    if (turns.length < 2) return
    const container = scrollContainerRef.current
    if (container === null) return
    const containerElement: HTMLDivElement = container
    let frame = 0

    function updateActiveTurn(element: HTMLDivElement) {
      const bounds = element.getBoundingClientRect()
      const probe = bounds.top + Math.min(176, bounds.height * 0.32)
      let current = turns[0]?.id
      for (const turn of turns) {
        const target = document.getElementById(conversationTurnAnchorId(turn.id))
        if (!target || target.getBoundingClientRect().top > probe) break
        current = turn.id
      }
      if (current) setActiveTurnId(current)
    }

    function onScroll() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => updateActiveTurn(containerElement))
    }

    frame = requestAnimationFrame(() => updateActiveTurn(containerElement))
    containerElement.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      cancelAnimationFrame(frame)
      containerElement.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [scrollContainerRef, turns])

  function locateTurn(turnId: string) {
    const target = document.getElementById(conversationTurnAnchorId(turnId))
    if (!target) return
    setActiveTurnId(turnId)
    onNavigate?.()
    target.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center',
    })
    target.focus({ preventScroll: true })
  }

  function selectTurn(index: number) {
    const turn = turns[index]
    if (turn) locateTurn(turn.id)
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    setHoveredIndex(nearestTurnIndex(event.currentTarget, event.clientY))
  }

  function onClick(event: ReactMouseEvent<HTMLButtonElement>) {
    const index =
      event.detail === 0 ? keyboardIndex : nearestTurnIndex(event.currentTarget, event.clientY)
    selectTurn(index)
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectTurn(keyboardIndex)
      return
    }
    let nextIndex = keyboardIndex
    if (event.key === 'ArrowUp') nextIndex = Math.max(0, keyboardIndex - 1)
    else if (event.key === 'ArrowDown') nextIndex = Math.min(turns.length - 1, keyboardIndex + 1)
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = turns.length - 1
    else return
    event.preventDefault()
    setKeyboardIndex(nextIndex)
  }

  if (turns.length < 2) return null

  const describedIndex = previewedIndex ?? activeIndex
  const describedTurn = turns[describedIndex]

  return (
    <nav
      className="pointer-events-none sticky top-0 z-10 hidden h-(--agent-message-viewport-height) min-h-0 w-12 items-center justify-center @3xl/chat:flex"
      aria-label="当前会话的用户轮次"
    >
      <button
        type="button"
        className="pointer-events-auto relative flex min-h-11 w-12 max-h-full flex-col justify-center overflow-visible rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        style={{ height: `min(100%, ${Math.max(44, turns.length * 20)}px)` }}
        aria-label={`当前第${activeIndex + 1}轮，共${turns.length}轮。预览第${describedIndex + 1}轮：${conversationTurnPreview(describedTurn?.text ?? '')}。使用上下方向键选择，按 Enter 定位。`}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHoveredIndex(null)}
        onFocus={() => {
          setRailFocused(true)
          setKeyboardIndex(activeIndex)
        }}
        onBlur={() => setRailFocused(false)}
        onKeyDown={onKeyDown}
        onClick={onClick}
      >
        {turns.map((turn, index) => {
          const active = turn.id === activeTurnId
          const previewed = previewedIndex === index
          const preview = conversationTurnPreview(turn.text)
          return (
            <span
              key={turn.id}
              data-turn-index={index}
              className="relative flex min-h-0 w-12 max-h-5 flex-1 shrink items-center"
            >
              <span
                className={cn(
                  'ml-3 h-0.5 w-7 origin-left rounded-full transition-[transform,background-color] duration-180 ease-(--ease-out) motion-reduce:transition-none',
                  active ? 'bg-accent-strong' : previewed ? 'bg-foreground' : 'bg-border',
                )}
                style={{
                  transform: `scaleX(${conversationTurnMarkerScale(index, previewedIndex)})`,
                }}
                aria-hidden="true"
              />
              <span
                className={cn(
                  'pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 w-60 max-w-[calc(var(--agent-minimap-gutter,17rem)-2rem)] -translate-x-1/2 translate-y-1 rounded-lg bg-accent-strong px-3 py-2 text-left text-accent-foreground opacity-0 shadow-md transition-[opacity,transform] duration-150 ease-(--ease-out) motion-reduce:transition-none',
                  previewed && 'translate-y-0 opacity-100',
                  hoveredIndex === index && 'delay-[180ms]',
                )}
                aria-hidden="true"
              >
                <span className="block text-sm font-medium">第 {index + 1} 轮</span>
                <span className="mt-0.5 line-clamp-2 text-sm leading-5 text-accent-foreground/80">
                  {preview}
                </span>
              </span>
            </span>
          )
        })}
      </button>
    </nav>
  )
}
