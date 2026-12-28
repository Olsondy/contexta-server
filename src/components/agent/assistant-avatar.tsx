'use client'

import { type Ref, useEffect, useId, useRef, useState } from 'react'
import type { BotFrame } from '@/components/agent/avatar/bloub/engine'
import {
  assistantAvatarStill,
  createAssistantAvatarPlayback,
} from '@/components/agent/avatar/playback'
import type { AssistantAvatarPresentation } from '@/components/agent/avatar/state'
import { cn } from '@/lib/utils'

const paper = 'var(--ctxa-surface)'
const tint = (amount: number) =>
  `color-mix(in srgb, currentColor ${100 - amount}%, ${paper} ${amount}%)`

type AssistantAvatarProps = Partial<AssistantAvatarPresentation> & {
  size?: 36 | 72
  className?: string
}

/** Saved replies render their final SVG immediately, without mounting a playback controller. */
export function AssistantAvatar(props: AssistantAvatarProps) {
  if (!props.animated && !props.followPointer) {
    return <AvatarPicture {...props} frame={assistantAvatarStill(props.state ?? 'idle')} />
  }
  return <AnimatedAssistantAvatar {...props} />
}

/** Stays mounted across still and moving states, so one can morph into the other. */
export function AnimatedAssistantAvatar({
  state = 'idle',
  animated = false,
  followPointer = false,
  size = 36,
  className,
}: AssistantAvatarProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [frame, setFrame] = useState(() => assistantAvatarStill(state))
  const presentation = useRef({ state, animated, followPointer })
  const update = useRef<(() => void) | null>(null)

  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const mouse = window.matchMedia('(any-hover: hover) and (any-pointer: fine)')
    let onScreen = false
    let listening = false
    const playback = createAssistantAvatarPlayback(presentation.current, {
      request: (callback) => window.requestAnimationFrame(callback),
      cancel: (handle) => window.cancelAnimationFrame(handle),
      paint: setFrame,
    })
    const leave = () => playback.pointer(null)
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') {
        leave()
        return
      }
      const rect = svg.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      playback.pointer({
        x: (event.clientX - rect.left - rect.width / 2) / 160,
        y: (event.clientY - rect.top - rect.height / 2) / 160,
      })
    }
    const exitWindow = (event: PointerEvent) => {
      if (!event.relatedTarget) leave()
    }
    const listen = (enabled: boolean) => {
      if (listening === enabled) return
      listening = enabled
      if (enabled) {
        window.addEventListener('pointermove', move, { passive: true })
        window.addEventListener('pointerout', exitWindow)
        window.addEventListener('blur', leave)
        document.addEventListener('scroll', leave, true)
      } else {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerout', exitWindow)
        window.removeEventListener('blur', leave)
        document.removeEventListener('scroll', leave, true)
      }
    }
    const refresh = () => {
      const enabled =
        presentation.current.followPointer &&
        onScreen &&
        !document.hidden &&
        !media.matches &&
        mouse.matches
      listen(enabled)
      playback.update({
        ...presentation.current,
        followPointer: enabled,
        visible: onScreen && !document.hidden,
        reducedMotion: media.matches,
      })
    }
    update.current = refresh
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? false
      refresh()
    })
    observer.observe(svg)
    document.addEventListener('visibilitychange', refresh)
    media.addEventListener('change', refresh)
    mouse.addEventListener('change', refresh)
    refresh()
    return () => {
      update.current = null
      observer.disconnect()
      document.removeEventListener('visibilitychange', refresh)
      media.removeEventListener('change', refresh)
      mouse.removeEventListener('change', refresh)
      listen(false)
      playback.dispose()
    }
  }, [])

  useEffect(() => {
    presentation.current = { state, animated, followPointer }
    update.current?.()
  }, [state, animated, followPointer])

  return (
    <AvatarPicture
      state={state}
      animated={animated}
      followPointer={followPointer}
      size={size}
      className={className}
      frame={frame}
      svgRef={svgRef}
    />
  )
}

function AvatarPicture({
  state = 'idle',
  animated = false,
  followPointer = false,
  size = 36,
  className,
  frame,
  svgRef,
}: AssistantAvatarProps & { frame: BotFrame; svgRef?: Ref<SVGSVGElement> }) {
  const id = useId().replace(/:/gu, '')
  const dots = frame.dots.map((dot, index) =>
    dot.d ? (
      <path
        // biome-ignore lint/suspicious/noArrayIndexKey: Engine particle slots have positional identity and no component state.
        key={`dot-${index}`}
        d={dot.d}
        transform={`translate(${dot.x} ${dot.y}) rotate(${dot.rot ?? 0}) scale(100)`}
        fill={dot.depth === undefined ? 'currentColor' : tint((1 - dot.depth) * 100)}
        opacity={dot.opacity}
      />
    ) : (
      <circle
        // biome-ignore lint/suspicious/noArrayIndexKey: Engine particle slots have positional identity and no component state.
        key={`dot-${index}`}
        cx={dot.x}
        cy={dot.y}
        r={dot.r}
        fill={dot.depth === undefined ? 'currentColor' : tint((1 - dot.depth) * 100)}
        opacity={dot.opacity}
      />
    ),
  )
  const arcs = (half: 'back' | 'front') => (
    <g fill="none" strokeLinecap="round">
      {frame.arcs.map((arc) => (
        <path
          key={arc.id}
          d={arc[half]}
          stroke={`url(#${id}-${arc.id})`}
          strokeWidth={arc.width}
          opacity={arc.opacity}
        />
      ))}
    </g>
  )
  return (
    <svg
      ref={svgRef}
      data-slot="assistant-avatar"
      data-state={state}
      data-animated={animated}
      data-follow-pointer={followPointer}
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="-158 -158 316 316"
      className={cn('shrink-0 overflow-visible text-accent', className)}
    >
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="-158" y="-158" width="316" height="316">
          <path d={frame.bodyPath} fill="white" />
          {frame.eyes.map((eye, index) => (
            <path
              // biome-ignore lint/suspicious/noArrayIndexKey: Eye slots are positional vector geometry, not a sortable list.
              key={`eye-${index}`}
              d={eye.d}
              transform={eye.matrix}
              opacity={eye.alpha}
              fill="black"
            />
          ))}
          {frame.notch ? (
            <circle cx={frame.notch.x} cy={frame.notch.y} r={frame.notch.r} fill="black" />
          ) : null}
        </mask>
        {frame.arcs.map((arc) => (
          <linearGradient
            key={arc.id}
            id={`${id}-${arc.id}`}
            gradientUnits="userSpaceOnUse"
            x1={arc.grad.x1}
            y1={arc.grad.y1}
            x2={arc.grad.x2}
            y2={arc.grad.y2}
          >
            {arc.grad.stops.map((stop, index) => (
              <stop
                // biome-ignore lint/suspicious/noArrayIndexKey: Stops are ordered positions in the engine gradient.
                key={`${index}-${stop}`}
                offset={index / (arc.grad.stops.length - 1)}
                stopColor={arcTint(stop)}
              />
            ))}
          </linearGradient>
        ))}
      </defs>
      {arcs('back')}
      {frame.dotsBehind ? dots : null}
      <g opacity={frame.bodyAlpha}>
        <path d={frame.bodyPath} fill={paper} />
        <g mask={`url(#${id})`}>
          <rect x="-158" y="-158" width="316" height="316" fill="currentColor" />
        </g>
      </g>
      {frame.dotsBehind ? null : dots}
      {frame.notif ? (
        <circle cx={frame.notif.x} cy={frame.notif.y} r={frame.notif.r} fill={tint(30)} />
      ) : null}
      {arcs('front')}
    </svg>
  )
}

function arcTint(source: string) {
  const channels = source.match(/[a-f\d]{2}/giu)
  const luminance =
    channels?.length === 3
      ? channels.reduce((sum, channel) => sum + Number.parseInt(channel, 16), 0) / 765
      : 0.5
  return tint(12 + luminance * 40)
}
