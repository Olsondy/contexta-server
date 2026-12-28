import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AssistantAvatar } from '@/components/agent/assistant-avatar'
import type { BotFrame } from '@/components/agent/avatar/bloub/engine'
import {
  assistantAvatarStill,
  createAssistantAvatarPlayback,
} from '@/components/agent/avatar/playback'
import type { AssistantAvatarState } from '@/components/agent/avatar/state'

function player(state: AssistantAvatarState = 'idle') {
  const frames: BotFrame[] = []
  const callbacks = new Map<number, (time: number) => void>()
  let nextId = 0
  let time = 0
  const playback = createAssistantAvatarPlayback(
    { state, animated: true },
    {
      request: (callback) => {
        const id = ++nextId
        callbacks.set(id, callback)
        return id
      },
      cancel: (id) => {
        callbacks.delete(id)
      },
      paint: (frame) => {
        frames.push(frame)
      },
    },
  )
  const update = (next: Partial<Parameters<typeof playback.update>[0]> = {}) =>
    playback.update({ state, animated: true, visible: true, reducedMotion: false, ...next })
  return {
    playback,
    frames,
    callbacks,
    update,
    advance(ms: number) {
      const end = time + ms
      while (time < end) {
        time += 16
        for (const [id, callback] of [...callbacks]) {
          callbacks.delete(id)
          callback(time)
        }
      }
    },
  }
}

describe('assistant avatar: visible playback', () => {
  it('follows the pointer with the original eyes while a static body stays still', () => {
    const p = player()
    p.update({ animated: false, followPointer: true })
    const original = p.frames.at(-1)
    p.playback.pointer({ x: -1, y: 0.5 })
    p.advance(1200)
    const looking = p.frames.at(-1)
    expect(looking?.bodyPath).toBe(original?.bodyPath)
    expect(looking?.eyes.map((eye) => eye.d)).toEqual(original?.eyes.map((eye) => eye.d))
    expect(looking?.eyes).not.toEqual(original?.eyes)
    expect(p.callbacks.size).toBe(0)
    p.playback.pointer({ x: 1, y: -0.5 })
    p.advance(1200)
    expect(p.frames.at(-1)?.eyes).not.toEqual(looking?.eyes)
    p.playback.pointer(null)
    p.advance(1200)
    expect(p.frames.at(-1)).toEqual(original)
    expect(p.callbacks.size).toBe(0)
  })

  it.each([
    ['a stopped Turn', { state: 'interrupted', animated: false }],
    ['a finished Turn that is already there', { state: 'completed', animated: false }],
    ['a finished Turn once its pose has settled', { state: 'completed', animated: true }],
    ['a created task once its pose has settled', { state: 'created', animated: true }],
  ] as const)('follows the pointer after %s', (_, pose) => {
    const p = player(pose.state)
    p.update({ ...pose, followPointer: true })
    p.advance(4000)
    p.playback.pointer({ x: 1, y: 1 })
    p.advance(500)
    const right = p.frames.at(-1)?.eyes
    p.playback.pointer({ x: -1, y: -1 })
    p.advance(500)
    expect(p.frames.at(-1)?.eyes).not.toEqual(right)
  })

  it('ignores gaze for older replies, other states, reduced motion and hidden avatars', () => {
    const p = player()
    for (const settings of [
      { followPointer: false },
      { followPointer: true, state: 'input' as const },
      { followPointer: true, state: 'confirmation' as const },
      { followPointer: true, state: 'failed' as const },
      { followPointer: true, reducedMotion: true },
      { followPointer: true, visible: false },
    ]) {
      p.update({ animated: false, ...settings })
      const original = p.frames.at(-1)
      p.playback.pointer({ x: 1, y: 1 })
      p.advance(500)
      expect(p.frames.at(-1)).toEqual(original)
      expect(p.callbacks.size).toBe(0)
    }
  })

  it('cancels gaze on ownership changes and disposal without scheduling stale work', () => {
    const p = player()
    p.update({ animated: false, followPointer: true })
    p.playback.pointer({ x: -1, y: -1 })
    p.advance(100)
    p.update({ animated: false, followPointer: false })
    expect(p.callbacks.size).toBe(0)
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('idle'))
    p.update({ animated: false, followPointer: true })
    p.playback.pointer({ x: 1, y: 1 })
    p.playback.dispose()
    p.playback.pointer({ x: -1, y: -1 })
    expect(p.callbacks.size).toBe(0)
  })

  it('returns to the default still on entering a stored Conversation', () => {
    const p = player()
    p.update({ followPointer: true })
    p.playback.pointer({ x: 1, y: 1 })
    p.advance(500)
    expect(p.frames.at(-1)?.eyes).not.toEqual(assistantAvatarStill('idle').eyes)
    p.update({ animated: false })
    p.playback.pointer({ x: -1, y: -1 })
    p.advance(1000)
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('idle'))
    expect(p.callbacks.size).toBe(0)
  })

  it('freezes the frame and cancels scheduled work while hidden, then resumes without a time jump', () => {
    const p = player('acting')
    p.update()
    p.advance(500)
    p.update({ visible: false })
    const count = p.frames.length
    expect(p.callbacks.size).toBe(0)
    p.advance(10_000)
    expect(p.frames).toHaveLength(count)
    p.update()
    const resumed = p.frames.at(-1)
    p.update({ visible: false })
    p.update()
    expect(p.frames.at(-1)).toEqual(resumed)
    expect(p.callbacks.size).toBe(1)
    p.playback.dispose()
    expect(p.callbacks.size).toBe(0)
    p.update()
    expect(p.callbacks.size).toBe(0)
  })

  it('honors reduced motion and historical frames while retaining the requested state', () => {
    const p = player('acting')
    p.update()
    p.advance(300)
    p.update({ reducedMotion: true })
    expect(p.callbacks.size).toBe(0)
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('acting'))
    p.update({ state: 'failed', reducedMotion: true })
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('failed'))
    p.update({ state: 'completed', animated: false })
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('idle'))
    expect(p.callbacks.size).toBe(0)
  })

  it.each(['completed', 'created', 'failed', 'input', 'confirmation', 'interrupted'] as const)(
    'lets %s finish without a permanent animation loop',
    (state) => {
      const p = player(state)
      p.update()
      p.advance(3500)
      expect(p.callbacks.size).toBe(0)
      const count = p.frames.length
      p.advance(3500)
      expect(p.frames).toHaveLength(count)
      if (state === 'completed' || state === 'created') {
        expect(p.frames.at(-1)?.eyes.map((eye) => eye.d)).toEqual(
          assistantAvatarStill('idle').eyes.map((eye) => eye.d),
        )
      }
    },
  )

  it.each(['understanding', 'acting', 'composing'] as const)(
    'keeps the %s pose visibly moving through a long stage',
    (state) => {
      const p = player(state)
      p.update()
      p.advance(12_000)
      const seen = p.frames.slice(-60)
      expect(new Set(seen.map((frame) => JSON.stringify(frame))).size).toBeGreaterThan(30)
      if (state !== 'understanding') {
        expect(seen.some((frame) => frame.arcs.some((arc) => arc.opacity > 0.9))).toBe(true)
      }
      p.playback.dispose()
    },
  )

  it('accepts rapid interrupted transitions without invalid SVG coordinates or multiple loops', () => {
    const p = player()
    p.update()
    for (const state of [
      'acting',
      'understanding',
      'confirmation',
      'failed',
      'composing',
    ] as const) {
      p.advance(80)
      p.update({ state })
      expect(p.callbacks.size).toBeLessThanOrEqual(1)
    }
    p.advance(1000)
    expect(JSON.stringify(p.frames)).not.toMatch(/NaN|Infinity/u)
    expect(p.frames.every((frame) => frame.bodyPath.startsWith('M'))).toBe(true)
    p.playback.dispose()
  })
})

describe('assistant avatar: theme', () => {
  it('inherits both themes for the body, background, notification and orbit without embedding fixed colors', () => {
    const html = renderToStaticMarkup(
      <>
        <AssistantAvatar state="acting" />
        <AssistantAvatar state="confirmation" />
        <AssistantAvatar size={72} />
      </>,
    )
    expect(html).toContain('text-accent')
    expect(html).toContain('fill="currentColor"')
    expect(html).toContain('var(--ctxa-surface)')
    expect(html).toContain('stop-color="color-mix(')
    expect(html).toContain('fill="color-mix(')
    expect(html).not.toMatch(/#[a-f\d]{6}/iu)
    const masks = [...html.matchAll(/<mask id="([^"]+)"/gu)].map((match) => match[1])
    expect(new Set(masks).size).toBe(3)
    expect(html).not.toContain('tabindex')
  })
})
