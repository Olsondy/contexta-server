import { type EffectCallback, isValidElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReviewNote } from '@/components/review-queue'

const hooks = vi.hoisted(() => ({
  capture: false,
  stateIndex: 0,
  refIndex: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  effects: [] as EffectCallback[],
}))

vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      // biome-ignore lint/correctness/useHookAtTopLevel: The direct component harness delegates ordinary SSR to React.
      if (!hooks.capture) return react.useState(initial)
      const index = hooks.stateIndex++
      if (!(index in hooks.states)) hooks.states[index] = initial
      return [
        hooks.states[index],
        (value: unknown) => {
          hooks.states[index] = value
        },
      ]
    },
    useRef: (initial: unknown) => {
      // biome-ignore lint/correctness/useHookAtTopLevel: The direct component harness delegates ordinary SSR to React.
      if (!hooks.capture) return react.useRef(initial)
      const index = hooks.refIndex++
      hooks.refs[index] ??= { current: initial }
      return hooks.refs[index]
    },
    useId: () => {
      // biome-ignore lint/correctness/useHookAtTopLevel: The direct component harness delegates ordinary SSR to React.
      if (!hooks.capture) return react.useId()
      return 'note-text'
    },
    useLayoutEffect: (effect: EffectCallback, deps: unknown[]) => {
      if (hooks.capture) hooks.effects.push(effect)
      // biome-ignore lint/correctness/useHookAtTopLevel: The direct component harness delegates ordinary SSR to React.
      else react.useLayoutEffect(effect, deps)
    },
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

function renderNote(note: string | null) {
  hooks.capture = true
  hooks.stateIndex = 0
  hooks.refIndex = 0
  hooks.effects = []
  try {
    return ReviewNote({ note })
  } finally {
    hooks.capture = false
  }
}

function button(note: string) {
  const result = renderNote(note)
  if (
    !isValidElement<{ onClick: () => void; 'aria-expanded': boolean }>(result) ||
    result.type !== 'button'
  ) {
    throw new Error('Expected an expandable note')
  }
  return result
}

function measure(scrollHeight: number, clientHeight = 40) {
  const text = { scrollHeight, clientHeight, style: { display: '', webkitLineClamp: '' } }
  const ref = hooks.refs[0]
  if (!ref) throw new Error('Missing note text ref')
  ref.current = text
  const cleanup = hooks.effects[0]?.()
  return { text, cleanup }
}

afterEach(() => {
  hooks.states = []
  hooks.refs = []
  hooks.effects = []
  hooks.capture = false
  vi.unstubAllGlobals()
})

describe('review note disclosure without a browser', () => {
  it('renders short notes and empty values as plain text during SSR', () => {
    expect(renderToStaticMarkup(<ReviewNote note={null} />)).toContain('—')
    const html = renderToStaticMarkup(<ReviewNote note="简短备注" />)
    expect(html).toContain('简短备注')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('cursor-pointer')
  })

  it('allows a one-pixel rounding tolerance and works without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    renderNote('完整备注')
    const { cleanup } = measure(41)
    expect(renderToStaticMarkup(renderNote('完整备注'))).not.toContain('<button')
    expect(cleanup).toBeUndefined()
  })

  it('expands only truncated notes and measures the clamped preview while expanded', () => {
    renderNote('长备注')
    const { text } = measure(80)
    const collapsed = button('长备注')
    expect(collapsed.props['aria-expanded']).toBe(false)
    collapsed.props.onClick()
    const expanded = button('长备注')
    expect(expanded.props['aria-expanded']).toBe(true)
    expect(renderToStaticMarkup(expanded)).toContain('-webkit-line-clamp:unset')
    text.style.display = 'block'
    text.style.webkitLineClamp = 'unset'
    Object.defineProperty(text, 'clientHeight', {
      get: () => (text.style.webkitLineClamp === '2' ? 40 : 80),
    })
    hooks.effects[0]?.()
    expect(button('长备注').props['aria-expanded']).toBe(true)
    expect(text.style).toEqual({ display: 'block', webkitLineClamp: 'unset' })
    button('长备注').props.onClick()
    expect(button('长备注').props['aria-expanded']).toBe(false)
  })

  it('rechecks resized containers and changed text, and disconnects its observer', () => {
    let resized = () => {}
    const disconnect = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback
        }
        observe = observe
        disconnect = disconnect
      },
    )
    renderNote('补充说明：较长备注')
    const { text, cleanup } = measure(80)
    expect(observe).toHaveBeenCalledWith(text)
    button('补充说明：较长备注').props.onClick()
    expect(button('替换后的备注').props['aria-expanded']).toBe(false)
    text.scrollHeight = 40
    resized()
    expect(renderToStaticMarkup(renderNote('替换后的备注'))).not.toContain('<button')
    cleanup?.()
    expect(disconnect).toHaveBeenCalledOnce()
  })
})
