'use client'

import { useEffect, useRef, useState } from 'react'
import {
  litMoonPath,
  type Moon,
  type MoonMode,
  moonHasEnded,
  moonIsStill,
  setMoonMode,
  stepMoon,
  stillMoon,
} from '@/components/agent/moon/geometry'
import { cn } from '@/lib/utils'

const FRAME_MS = 1000 / 30

/** Decorative: the text beside it always names the state. */
export function TurnMoon({ mode, className }: { mode: MoonMode; className?: string }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [moon, setMoon] = useState(() => stillMoon(mode))
  const current = useRef(moon)

  useEffect(() => {
    const svg = svgRef.current
    current.current = setMoonMode(current.current, mode)
    if (!svg || moonIsStill(current.current)) return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    let handle: number | undefined
    let last: number | undefined
    let onScreen = false

    function frame(time: number) {
      handle = undefined
      const elapsed = last === undefined ? 0 : time - last
      if (last === undefined || elapsed >= FRAME_MS - 1) {
        last = time
        current.current = stepMoon(current.current, Math.min(elapsed, 100) / 1000)
        setMoon(current.current)
      }
      if (!moonIsStill(current.current)) handle = window.requestAnimationFrame(frame)
    }
    function refresh() {
      if (handle !== undefined) window.cancelAnimationFrame(handle)
      handle = undefined
      last = undefined
      if (media.matches) {
        current.current = stillMoon(mode)
        setMoon(current.current)
      } else if (onScreen && !document.hidden && !moonIsStill(current.current)) {
        handle = window.requestAnimationFrame(frame)
      }
    }
    const observer = new IntersectionObserver((entries) => {
      onScreen = entries.at(-1)?.isIntersecting ?? false
      refresh()
    })
    observer.observe(svg)
    document.addEventListener('visibilitychange', refresh)
    media.addEventListener('change', refresh)
    return () => {
      if (handle !== undefined) window.cancelAnimationFrame(handle)
      observer.disconnect()
      document.removeEventListener('visibilitychange', refresh)
      media.removeEventListener('change', refresh)
    }
  }, [mode])

  return <MoonPicture moon={moon} svgRef={svgRef} className={className} />
}

function MoonPicture({
  moon,
  svgRef,
  className,
}: {
  moon: Moon
  svgRef: React.Ref<SVGSVGElement>
  className?: string
}) {
  return (
    <svg
      ref={svgRef}
      data-slot="turn-moon"
      data-mode={moon.mode}
      viewBox="-12 -12 24 24"
      aria-hidden="true"
      focusable="false"
      className={cn('size-4 shrink-0 overflow-visible', className)}
    >
      {moon.disc > 0 ? (
        <g opacity={moon.disc}>
          <circle r="10" fill="none" stroke="currentColor" strokeOpacity=".22" strokeWidth="1.4" />
          <path
            transform={`rotate(${((moon.angle * 180) / Math.PI).toFixed(2)})`}
            fill="currentColor"
            d={litMoonPath(moon.phase, 10.6)}
          />
        </g>
      ) : null}
      {moonHasEnded(moon.mode) && moon.glyph > 0 ? <Glyph moon={moon} /> : null}
    </svg>
  )
}

function Glyph({ moon }: { moon: Moon }) {
  if (moon.mode === 'stopped') {
    return (
      <rect
        x="-5.5"
        y="-5.5"
        width="11"
        height="11"
        rx="2"
        fill="currentColor"
        opacity={moon.glyph}
      />
    )
  }
  if (moon.mode === 'failed') {
    return (
      <>
        <Stroke d="M-5.5 -5.5L5.5 5.5" drawn={moon.glyph / 0.55} />
        <Stroke d="M5.5 -5.5L-5.5 5.5" drawn={(moon.glyph - 0.45) / 0.55} />
      </>
    )
  }
  return <Stroke d="M-7 .5L-2 5.5L7.5 -5" drawn={moon.glyph} />
}

function Stroke({ d, drawn }: { d: string; drawn: number }) {
  if (drawn <= 0) return null
  return (
    <path
      d={d}
      pathLength={1}
      strokeDasharray={drawn < 1 ? `${drawn.toFixed(3)} 2` : undefined}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
}
