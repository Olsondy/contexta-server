import { BotEngine, type BotFrame, type Look } from './bloub/engine'
import type { StateId } from './bloub/states'
import type { AssistantAvatarPresentation, AssistantAvatarState } from './state'

const visualStates: Record<AssistantAvatarState, StateId> = {
  idle: 'idle',
  understanding: 'thinking',
  acting: 'orbit',
  composing: 'play',
  input: 'wide',
  confirmation: 'notify',
  created: 'burst',
  completed: 'wink',
  failed: 'alert',
  interrupted: 'idle',
}

export function assistantAvatarStill(state: AssistantAvatarState, look?: Look): BotFrame {
  const engine = new BotEngine(100, state in playsOnce ? 'idle' : visualStates[state])
  if (look) engine.setLook(look, 0)
  return engine.sample(state === 'failed' ? 2.2 : 0.9)
}

type PlaybackInput = AssistantAvatarPresentation & { visible: boolean; reducedMotion: boolean }
const restingLook: Look = { yaw: 0, pitch: 0, mix: 0, spin: 0, wander: 1 }
const lookKeys = ['yaw', 'pitch', 'mix', 'spin', 'wander'] as const

/** Seconds after which a pose that plays once gives way to the round resting pose. */
const playsOnce: Partial<Record<AssistantAvatarState, number>> = { completed: 1.7, created: 2.6 }

/** Owns only the avatar clock; its scheduler is supplied by the mounting surface. */
export function createAssistantAvatarPlayback(
  initial: AssistantAvatarPresentation,
  scheduler: {
    request: (callback: (time: number) => void) => number
    cancel: (handle: number) => void
    paint: (frame: BotFrame) => void
  },
) {
  let input: PlaybackInput = { ...initial, visible: false, reducedMotion: true }
  const engine = new BotEngine(100, visualStates[input.state])
  let clock = 0
  let entered = 0
  let last: number | undefined
  let paintedAt = -Infinity
  let handle: number | undefined
  let disposed = false
  let settled = false
  let look = { ...restingLook }
  let targetLook = { ...restingLook }

  function duration() {
    const once = playsOnce[input.state]
    if (once !== undefined) return once + 0.5
    if (input.state === 'failed') return 2.2
    if (input.state === 'confirmation' || input.state === 'input') return 1.2
    if (input.state === 'interrupted') return 0
    return Infinity
  }

  function animating() {
    return input.animated && !input.reducedMotion && input.visible && clock - entered < duration()
  }

  function following() {
    return (
      input.followPointer &&
      input.visible &&
      !input.reducedMotion &&
      // Every round resting pose follows; a pose that plays once does so after it has settled.
      (input.state === 'idle' ||
        input.state === 'interrupted' ||
        (input.state in playsOnce && (!input.animated || clock - entered >= duration())))
    )
  }

  function gazeMoving() {
    return following() && lookKeys.some((key) => look[key] !== targetLook[key])
  }

  function moving() {
    return animating() || gazeMoving()
  }

  function cancel() {
    if (handle !== undefined) scheduler.cancel(handle)
    handle = undefined
    last = undefined
  }

  function sample() {
    if (!input.animated || input.reducedMotion || input.state === 'interrupted') {
      return assistantAvatarStill(input.state, look)
    }
    const once = playsOnce[input.state]
    if (once !== undefined && !settled && clock - entered >= once) {
      engine.setState('idle', clock)
      settled = true
    }
    // Gaze has its own easing; keep the pose clock frozen for static replies.
    engine.setLook(look, clock - 1)
    return engine.sample(clock)
  }

  function frame(time: number) {
    handle = undefined
    if (disposed || !moving()) return
    const delta = last === undefined ? 1 / 60 : Math.min(Math.max(0, time - last) / 1000, 0.1)
    if (animating() && last !== undefined) clock += delta
    last = time
    if (gazeMoving()) {
      const amount = 1 - Math.exp(-delta / 0.065)
      for (const key of lookKeys) {
        look[key] += (targetLook[key] - look[key]) * amount
        if (Math.abs(targetLook[key] - look[key]) < 0.001) look[key] = targetLook[key]
      }
    }
    if (time - paintedAt >= 1000 / 30 || !moving()) {
      scheduler.paint(sample())
      paintedAt = time
    }
    if (moving()) handle = scheduler.request(frame)
    else last = undefined
  }

  return {
    pointer(point: { x: number; y: number } | null) {
      if (disposed || !following()) return
      if (point && !Number.isFinite(point.x + point.y)) return
      targetLook = point
        ? {
            yaw: Math.max(-1, Math.min(1, point.x)) * 32,
            pitch: Math.max(-1, Math.min(1, -point.y)) * 26,
            mix: 1,
            spin: 0,
            wander: 0,
          }
        : { ...restingLook }
      if (moving() && handle === undefined) handle = scheduler.request(frame)
    },
    update(next: PlaybackInput) {
      if (disposed) return
      if (next.state !== input.state) {
        engine.setState(visualStates[next.state], clock)
        entered = clock
        settled = false
      }
      input = next
      if (!following()) {
        look = { ...restingLook }
        targetLook = { ...restingLook }
      }
      if (!moving()) cancel()
      if (!input.animated || input.reducedMotion || input.state === 'interrupted') {
        scheduler.paint(sample())
      } else if (input.visible) {
        scheduler.paint(sample())
      }
      if (moving() && handle === undefined) handle = scheduler.request(frame)
    },
    dispose() {
      disposed = true
      cancel()
    },
  }
}
