'use client'

import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react'

type ScrollPosition = { top: number; following: boolean }

/** The position belongs to this visit to a conversation, not to individual message updates. */
export function bindConversationScroll(
  viewport: HTMLElement,
  content: HTMLElement,
  position: ScrollPosition,
) {
  function followLatest() {
    if (!position.following || viewport.clientHeight === 0) return
    viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
    position.top = viewport.scrollTop
  }

  function onScroll() {
    const top = viewport.scrollTop
    // A deliberate move upwards (including history navigation) releases following,
    // even if it is only a few pixels away from the bottom.
    if (top < position.top - 1) position.following = false
    else if (viewport.scrollHeight - viewport.clientHeight - top <= 2) position.following = true
    position.top = top
  }

  if (position.following) followLatest()
  else viewport.scrollTop = position.top
  viewport.addEventListener('scroll', onScroll, { passive: true })
  const observer = new ResizeObserver(followLatest)
  // Text reveal, delayed font layout, cards, and composer resizing all change the bottom.
  observer.observe(content)
  observer.observe(viewport)
  return () => {
    observer.disconnect()
    viewport.removeEventListener('scroll', onScroll)
  }
}

export function useConversationScroll({
  conversationId,
  visible,
  viewportRef,
  contentRef,
}: {
  conversationId?: string
  visible: boolean
  viewportRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
}) {
  const visit = useRef<{ conversationId?: string; position: ScrollPosition } | null>(null)
  useLayoutEffect(() => {
    if (!visit.current || visit.current.conversationId !== conversationId) {
      visit.current = { conversationId, position: { top: 0, following: true } }
    }
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!visible || !viewport || !content) return
    return bindConversationScroll(viewport, content, visit.current.position)
  }, [conversationId, visible, viewportRef, contentRef])
  return useCallback(() => {
    if (visit.current) visit.current.position.following = false
  }, [])
}
