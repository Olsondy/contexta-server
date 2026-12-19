import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AgentMessage } from '@/components/agent/agent-message'
import { AssistantAvatar } from '@/components/agent/assistant-avatar'
import type { BotFrame } from '@/components/agent/avatar/bloub/engine'
import {
  assistantAvatarStill,
  createAssistantAvatarPlayback,
} from '@/components/agent/avatar/playback'
import { type AssistantAvatarState, assistantAvatarForTurn } from '@/components/agent/avatar/state'
import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'

const complete: AgentTurnStage = {
  phase: 'completed',
  artifactKind: 'text',
  intervention: 'none',
}

describe('assistant avatar: public conversation state', () => {
  it.each(['understanding', 'acting', 'composing'] as const)(
    'uses the public %s phase without inspecting reply text',
    (phase) => {
      const stage: AgentTurnStage =
        phase === 'composing'
          ? { phase, artifactKind: 'scheme', intervention: 'confirmation_required' }
          : { phase }
      expect(assistantAvatarForTurn({ stage, current: true, busy: true })).toEqual({
        state: phase,
        animated: true,
      })
    },
  )

  it('shows a working pose from submission through stop settlement, including recovery errors', () => {
    expect(assistantAvatarForTurn({ current: true, busy: true }).state).toBe('understanding')
    expect(
      assistantAvatarForTurn({
        current: true,
        stage: { phase: 'interrupted' },
        stopping: true,
        failed: true,
      }),
    ).toEqual({ state: 'acting', animated: true })
    expect(assistantAvatarForTurn({ current: true, stage: { phase: 'interrupted' } })).toEqual({
      state: 'interrupted',
      animated: false,
    })
    expect(assistantAvatarForTurn({ current: true, failed: true }).state).toBe('failed')
  })

  it('only interprets intervention on the live completed turn', () => {
    expect(assistantAvatarForTurn({ current: true, stage: complete }).state).toBe('completed')
    expect(
      assistantAvatarForTurn({
        current: true,
        stage: { ...complete, intervention: 'input_required' },
      }).state,
    ).toBe('input')
    expect(
      assistantAvatarForTurn({
        current: true,
        stage: { ...complete, intervention: 'confirmation_required' },
      }).state,
    ).toBe('confirmation')
    for (const stage of [
      complete,
      { ...complete, intervention: 'confirmation_required' } as const,
      { phase: 'acting' } as const,
    ]) {
      expect(assistantAvatarForTurn({ stage })).toEqual({ state: 'idle', animated: false })
    }
    expect(assistantAvatarForTurn({ stage: { phase: 'failed' } })).toEqual({
      state: 'failed',
      animated: false,
    })
  })
})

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

  it('ignores gaze for older replies, other states, reduced motion and hidden avatars', () => {
    const p = player()
    for (const settings of [
      { followPointer: false },
      { followPointer: true, state: 'input' as const },
      { followPointer: true, state: 'confirmation' as const },
      { followPointer: true, state: 'failed' as const },
      { followPointer: true, state: 'interrupted' as const },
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

  it('restores the default still when a live reply becomes saved history', () => {
    const p = player()
    p.update({ followPointer: true })
    p.playback.pointer({ x: 1, y: 1 })
    p.advance(500)
    expect(p.frames.at(-1)?.eyes).not.toEqual(assistantAvatarStill('idle').eyes)
    p.update(assistantAvatarForTurn({ stage: complete }))
    expect(p.frames.at(-1)).toEqual(assistantAvatarStill('idle'))
    expect(p.callbacks.size).toBe(0)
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

  it.each(['completed', 'failed', 'input', 'confirmation', 'interrupted'] as const)(
    'lets %s finish without a permanent animation loop',
    (state) => {
      const p = player(state)
      p.update()
      p.advance(3500)
      expect(p.callbacks.size).toBe(0)
      const count = p.frames.length
      p.advance(3500)
      expect(p.frames).toHaveLength(count)
      if (state === 'completed') {
        expect(p.frames.at(-1)?.eyes.map((eye) => eye.d)).toEqual(
          assistantAvatarStill('idle').eyes.map((eye) => eye.d),
        )
      }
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

describe('assistant avatar: message presentation', () => {
  it('keeps identity and state text accessible while excluding decorative avatars from user messages', () => {
    const user = renderToStaticMarkup(<AgentMessage messageRole="user">用户需求</AgentMessage>)
    const assistant = renderToStaticMarkup(
      <AgentMessage messageRole="assistant" stage={{ phase: 'understanding' }} stageLive>
        回复
      </AgentMessage>,
    )
    expect(user).not.toContain('assistant-avatar')
    expect(assistant).toContain('内容运营助手')
    expect(assistant).toContain('正在理解你的需求')
    expect(assistant).toMatch(/data-slot="assistant-avatar"[^>]*aria-hidden="true"/u)
    expect(assistant).toContain('width="36"')
  })

  it.each(['input_required', 'confirmation_required'] as const)(
    'renders saved %s replies in the default still pose',
    (intervention) => {
      const history = renderToStaticMarkup(
        <AgentMessage messageRole="assistant" stage={{ ...complete, intervention }} />,
      )
      expect(history).toContain('data-state="idle" data-animated="false"')
      expect(history).toContain('data-follow-pointer="false"')
    },
  )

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
