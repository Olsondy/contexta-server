'use client'

import { useEffect, useRef, useState } from 'react'
import { createAgentTextReveal } from '@/components/agent/agent-text-reveal'

/** Mounted at the workbench so a live → saved row replacement cannot reset its cursor. */
export function useAgentReplyReveal({
  turnId,
  text,
  receiving,
  immediate,
  feedbackMs,
}: {
  turnId?: string
  text: string
  receiving: boolean
  immediate: boolean
  feedbackMs: number
}) {
  const [paint, setPaint] = useState({ turnId, text: '', bypass: false })
  const [settledTurn, setSettledTurn] = useState<string>()
  const wakeRef = useRef<(() => void) | null>(null)
  const input = useRef({ text, immediate })
  // Effects below run in declaration order, before playback consumes this input.
  useEffect(() => {
    input.current = { text, immediate }
    wakeRef.current?.()
  }, [text, immediate])

  useEffect(() => {
    if (!turnId) return
    const engine = createAgentTextReveal()
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let handle: number | undefined
    let previous: number | undefined
    function frame(now?: number) {
      handle = undefined
      const bypass = preference.matches || document.hidden || input.current.immediate
      engine.update(input.current.text, bypass)
      if (now !== undefined && previous !== undefined) engine.advance(Math.min(now - previous, 100))
      previous = now
      setPaint((current) =>
        current.turnId === turnId && current.text === engine.text && current.bypass === bypass
          ? current
          : { turnId, text: engine.text, bypass },
      )
      if (engine.pending) handle = requestAnimationFrame(frame)
    }
    function resume() {
      if (handle !== undefined) cancelAnimationFrame(handle)
      previous = undefined
      frame()
    }
    // Wake only when new text arrives; no frame loop while waiting on the provider.
    const wake = () => {
      if (handle === undefined || input.current.immediate) resume()
    }
    wakeRef.current = wake
    preference.addEventListener('change', resume)
    document.addEventListener('visibilitychange', resume)
    resume()
    return () => {
      if (handle !== undefined) cancelAnimationFrame(handle)
      preference.removeEventListener('change', resume)
      document.removeEventListener('visibilitychange', resume)
      wakeRef.current = null
    }
  }, [turnId])

  const bypass = immediate || (paint.turnId === turnId && paint.bypass)
  const displayed = !turnId || bypass ? text : paint.turnId === turnId ? paint.text : ''
  const pending = Boolean(turnId && !bypass && displayed !== text)
  useEffect(() => {
    if (!turnId || receiving || pending || !text) return
    if (bypass) {
      setSettledTurn(turnId)
      return
    }
    const timer = setTimeout(() => setSettledTurn(turnId), feedbackMs)
    return () => clearTimeout(timer)
  }, [turnId, receiving, pending, text, bypass, feedbackMs])

  return {
    text: displayed,
    pending,
    active: Boolean(turnId && !bypass && settledTurn !== turnId),
  }
}
