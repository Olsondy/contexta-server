'use client'

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatedAssistantAvatar } from '@/components/agent/assistant-avatar'
import type { AssistantAvatarPresentation } from '@/components/agent/avatar/state'
import { cn } from '@/lib/utils'

const working = new Set(['understanding', 'acting', 'composing'])
/** A working pose needs its morph plus a moment to be read. */
const MIN_WORKING_MS = 1_100

/**
 * The one avatar of a Conversation. It is anchored to the bottom left of the input area, which the
 * composer and the question card share; in an empty Conversation a transform centres it on `seatRef`.
 */
export function ConversationAvatar({
  pose,
  scope,
  empty,
  seatRef,
}: {
  pose: AssistantAvatarPresentation
  /** The open Conversation; undefined until its first message is stored. */
  scope?: string
  empty: boolean
  seatRef: RefObject<HTMLElement | null>
}) {
  const shown = useHeldPose(pose, scope)
  const holderRef = useRef<HTMLSpanElement>(null)
  const [transform, setTransform] = useState<string>()

  useLayoutEffect(() => {
    if (!empty) {
      setTransform(undefined)
      return
    }
    function place() {
      const holder = holderRef.current?.parentElement?.getBoundingClientRect()
      const seat = seatRef.current?.getBoundingClientRect()
      if (!holder || !seat) return
      // The holder's own corner is 12px in from the input area, and it is 36px wide.
      const x = seat.left + seat.width / 2 - (holder.left + 12 + 18)
      const y = seat.top + seat.height / 2 - (holder.bottom - 12 - 18)
      setTransform(`translate(${x}px, ${y}px) scale(2)`)
    }
    place()
    const observer = new ResizeObserver(place)
    if (holderRef.current?.parentElement) observer.observe(holderRef.current.parentElement)
    if (seatRef.current) observer.observe(seatRef.current)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [empty, seatRef])

  return (
    <span
      ref={holderRef}
      data-slot="conversation-avatar"
      className={cn(
        'pointer-events-none absolute bottom-3 left-3 z-10 size-9',
        // Only the drop after sending moves; opening another Conversation places it at once.
        !empty &&
          working.has(pose.state) &&
          'transition-transform duration-620 ease-(--ease-drawer)',
        'motion-reduce:transition-none',
        // Until it is measured it would sit in the wrong place.
        empty && !transform && 'invisible',
      )}
      style={{ transform }}
    >
      <AnimatedAssistantAvatar {...shown} />
    </span>
  )
}

function useHeldPose(
  wanted: AssistantAvatarPresentation,
  scope?: string,
): AssistantAvatarPresentation {
  const { state, animated, followPointer } = wanted
  // A resting pose that is already there on arrival is not news, so it does not play.
  const [shown, setShown] = useState<AssistantAvatarPresentation>(() =>
    working.has(state) || state === 'idle'
      ? wanted
      : { state: state === 'created' ? 'completed' : state, animated: false, followPointer },
  )
  const since = useRef(-Infinity)
  const arrived = useRef(state)
  const arrivedScope = useRef(scope)

  useEffect(() => {
    // A new Conversation gets its id midway; only leaving a stored one is a switch.
    const switched = arrivedScope.current !== undefined && arrivedScope.current !== scope
    arrivedScope.current = scope
    if (switched && !working.has(state)) {
      arrived.current = state
      setShown({ state, animated: animated && state === 'idle', followPointer })
      return
    }
    if (arrived.current === state && !working.has(state) && state !== 'idle') return
    const show = () => {
      since.current = performance.now()
      setShown((current) =>
        // A request that has been dealt with ends like any other finished work.
        state === 'idle' &&
        !animated &&
        (current.state === 'input' || current.state === 'confirmation')
          ? { state: 'completed', animated: true, followPointer }
          : { state, animated, followPointer },
      )
    }
    const held = MIN_WORKING_MS - (performance.now() - since.current)
    const bothWorking = working.has(state) && working.has(arrived.current)
    arrived.current = state
    if (!bothWorking || held <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, held)
    return () => clearTimeout(timer)
  }, [state, animated, followPointer, scope])

  return shown
}
