import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAgentReplyReveal } from '@/components/agent/use-agent-reply-reveal'

// A deterministic hook host, without a browser or additional DOM dependencies.
const host = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  dirty: false,
  effects: [] as Array<() => void>,
  cleanups: new Map<number, () => void>(),
}))
vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = host.index++
    if (!(index in host.slots)) host.slots[index] = initial
    return [
      host.slots[index],
      (value: unknown) => {
        const next = typeof value === 'function' ? value(host.slots[index]) : value
        if (!Object.is(next, host.slots[index])) host.dirty = true
        host.slots[index] = next
      },
    ]
  },
  useRef(initial: unknown) {
    const index = host.index++
    if (!(index in host.slots)) host.slots[index] = { current: initial }
    return host.slots[index]
  },
  useEffect(effect: () => (() => void) | undefined, dependencies: unknown[]) {
    const index = host.index++
    const previous = host.slots[index] as unknown[] | undefined
    if (previous && dependencies.every((value, i) => Object.is(value, previous[i]))) return
    host.slots[index] = dependencies
    host.effects.push(() => {
      host.cleanups.get(index)?.()
      host.cleanups.delete(index)
      const cleanup = effect()
      if (cleanup) host.cleanups.set(index, cleanup)
    })
  },
}))

let input: Parameters<typeof useAgentReplyReveal>[0]
let output: ReturnType<typeof useAgentReplyReveal>
let time = 0
let nextFrame = 0
const frames = new Map<number, FrameRequestCallback>()
const visibility = new EventTarget()
const preference = Object.assign(new EventTarget(), { matches: false })
const page = Object.assign(visibility, { hidden: false })

function render() {
  for (let pass = 0; pass < 20; pass++) {
    host.index = 0
    host.dirty = false
    // biome-ignore lint/correctness/useHookAtTopLevel: deterministic test host rerenders the same hook order
    output = useAgentReplyReveal(input)
    const effects = host.effects.splice(0)
    for (const effect of effects) effect()
    if (!host.dirty) return output
  }
  throw new Error('Hook failed to settle')
}

function tick(milliseconds: number) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 20) {
    time += 20
    const callbacks = [...frames.values()]
    frames.clear()
    for (const callback of callbacks) callback(time)
    vi.advanceTimersByTime(20)
    render()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  host.slots = []
  host.effects = []
  host.cleanups.clear()
  frames.clear()
  time = 0
  preference.matches = false
  page.hidden = false
  vi.stubGlobal('window', { matchMedia: () => preference })
  vi.stubGlobal('document', page)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  input = {
    turnId: 'turn',
    text: '字'.repeat(180),
    receiving: true,
    immediate: false,
    feedbackMs: 1200,
  }
})

afterEach(() => {
  for (const cleanup of host.cleanups.values()) cleanup()
  expect(frames.size).toBe(0)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('continues revealing after network completion and history replacement, then finishes feedback', () => {
  render()
  tick(200)
  const prefix = output.text
  expect(prefix.length).toBeGreaterThan(0)
  expect(prefix.length).toBeLessThan(input.text.length)
  input = { ...input, receiving: false }
  render()
  expect(output.text).toBe(prefix)
  expect(output.pending).toBe(true)
  tick(2400)
  expect(output.text).toBe(input.text)
  expect(output.pending).toBe(false)
  expect(output.active).toBe(true)
  tick(1200)
  expect(output.active).toBe(false)
})

it('does not starve the clock when new chunks arrive every frame', () => {
  input.text = ''
  render()
  for (let i = 0; i < 30; i++) {
    input.text += '新字'
    render()
    tick(20)
  }
  expect(output.text.length).toBeGreaterThan(20)
})

it('shows history immediately and drops the previous reply on a conversation switch', () => {
  render()
  tick(200)
  input = { ...input, turnId: undefined, text: '历史全文', receiving: false }
  render()
  expect(output).toEqual({ text: '历史全文', pending: false, active: false })
  expect(frames.size).toBe(0)
  input = { ...input, turnId: 'next-turn', text: '下一轮的全新回复', receiving: true }
  render()
  expect(output.text).toBe('')
  tick(100)
  expect(output.text).not.toContain('字')
})

it.each(['stop', 'reduced-motion', 'hidden'] as const)(
  'flushes and cancels animation on %s',
  (mode) => {
    render()
    tick(100)
    if (mode === 'stop') input.immediate = true
    if (mode === 'reduced-motion') {
      preference.matches = true
      preference.dispatchEvent(new Event('change'))
    }
    if (mode === 'hidden') {
      page.hidden = true
      page.dispatchEvent(new Event('visibilitychange'))
    }
    render()
    expect(output.text).toBe(input.text)
    expect(output.pending).toBe(false)
    expect(output.active).toBe(false)
    expect(frames.size).toBe(0)
  },
)
