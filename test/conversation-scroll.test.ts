import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindConversationScroll } from '@/components/agent/use-conversation-scroll'

let resized: () => void
const disconnect = vi.fn()
const observe = vi.fn()
const cleanups: Array<() => void> = []

beforeEach(() => {
  vi.clearAllMocks()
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
})
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.unstubAllGlobals()
})

function mount(position = { top: 0, following: true }) {
  const viewport = Object.assign(new EventTarget(), {
    scrollHeight: 1200,
    clientHeight: 400,
    scrollTop: 0,
  })
  const content = {} as HTMLElement
  const cleanup = bindConversationScroll(viewport as unknown as HTMLElement, content, position)
  cleanups.push(cleanup)
  return {
    viewport,
    position,
    cleanup,
    scroll(top: number) {
      viewport.scrollTop = top
      viewport.dispatchEvent(new Event('scroll'))
    },
  }
}

it('opens at the latest reply and follows text growth and composer resizing', () => {
  const { viewport } = mount()
  expect(viewport.scrollTop).toBe(800)
  expect(observe).toHaveBeenCalledTimes(2)
  viewport.scrollHeight = 1400
  resized()
  expect(viewport.scrollTop).toBe(1000)
  viewport.clientHeight = 300
  resized()
  expect(viewport.scrollTop).toBe(1100)
})

it('keeps the reading position after scrolling up, and resumes only on returning to the bottom', () => {
  const { viewport, position, scroll } = mount()
  scroll(790)
  expect(position.following).toBe(false)
  viewport.scrollHeight = 1600
  resized()
  expect(viewport.scrollTop).toBe(790)
  scroll(1200)
  expect(position.following).toBe(true)
  viewport.scrollHeight = 1700
  resized()
  expect(viewport.scrollTop).toBe(1300)
})

it('preserves a history position across tab remounts and releases listeners on cleanup', () => {
  const previous = mount()
  previous.scroll(230)
  previous.cleanup()
  previous.scroll(100)
  expect(previous.position.top).toBe(230)
  const restored = mount(previous.position)
  expect(restored.viewport.scrollTop).toBe(230)
  restored.viewport.scrollHeight = 1800
  resized()
  expect(restored.viewport.scrollTop).toBe(230)
  expect(disconnect).toHaveBeenCalled()
})

it('does not override an explicit historical jump even before the scroll event arrives', () => {
  const { viewport, position } = mount()
  position.following = false
  viewport.scrollTop = 150
  resized()
  expect(viewport.scrollTop).toBe(150)
})

it('waits for a visible viewport before initial positioning', () => {
  const { viewport } = mount()
  viewport.clientHeight = 0
  viewport.scrollHeight = 1700
  resized()
  expect(viewport.scrollTop).toBe(800)
  viewport.clientHeight = 400
  resized()
  expect(viewport.scrollTop).toBe(1300)
})
