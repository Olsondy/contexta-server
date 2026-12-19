import { type EffectCallback, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TtsJobItemList, TtsJobList } from '@/components/tts-job-list'
import type { TtsJobDetail } from '@/modules/content/tts/contracts'

const hooks = vi.hoisted(() => ({
  effects: [] as EffectCallback[],
  refs: [] as Array<{ current: unknown }>,
  captureState: false,
  stateIndex: 0,
  states: [] as unknown[],
}))
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      // biome-ignore lint/correctness/useHookAtTopLevel: Direct invocation uses a state harness; child SSR delegates to React.
      if (!hooks.captureState) return react.useState(initial)
      const index = hooks.stateIndex++
      hooks.states[index] ??= initial
      return [
        hooks.states[index],
        (update: unknown) => {
          hooks.states[index] = typeof update === 'function' ? update(hooks.states[index]) : update
        },
      ]
    },
    useEffect: (effect: EffectCallback) => hooks.effects.push(effect),
    useRef: (initial: unknown) => {
      const ref = react.useRef(initial)
      hooks.refs.push(ref)
      return ref
    },
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/app/dashboard/actions/tts', () => ({
  createManualTtsForRevisionAction: vi.fn(),
  retryFailedTtsJobsAction: vi.fn(),
}))

const detail: TtsJobDetail = {
  job: {
    id: 'attempt-1',
    trigger: 'manual',
    status: 'succeeded',
    providerCode: 'fake',
    voiceCode: 'fake',
    itemCount: 0,
    succeededCount: 0,
    failedCount: 0,
    failureCodes: [],
    providerCallCount: 0,
    failedProviderCallCount: 0,
    inputCharacters: 0,
    averageLatencyMs: null,
    latestSupplierRequestId: null,
    words: [],
    wordCount: 0,
    createdAt: new Date('2026-11-21T00:00:00Z'),
    completedAt: null,
  },
  items: [],
}

afterEach(() => {
  hooks.effects.length = 0
  hooks.refs.length = 0
  hooks.states.length = 0
  hooks.captureState = false
  vi.unstubAllGlobals()
})

describe('audio attempt positioning without a browser', () => {
  it.each([false, true])(
    'positions the requested row with reduced motion %s and cleans up feedback',
    (reduceMotion) => {
      renderToStaticMarkup(<TtsJobItemList detail={detail} focusAttemptId="attempt-1" />)
      const scrollIntoView = vi.fn()
      const target = hooks.refs[0]
      if (!target) throw new Error('Missing execution-row reference')
      target.current = { scrollIntoView }
      const setTimeout = vi.fn(() => 9)
      const clearTimeout = vi.fn()
      const cancelAnimationFrame = vi.fn()
      vi.stubGlobal('window', {
        matchMedia: () => ({ matches: reduceMotion }),
        setTimeout,
        clearTimeout,
      })
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        callback(0)
        return 7
      })
      vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
      const cleanup = hooks.effects[0]?.()
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: 'nearest',
        behavior: reduceMotion ? 'auto' : 'smooth',
      })
      expect(setTimeout).toHaveBeenCalledWith(expect.any(Function), 1600)
      cleanup?.()
      expect(clearTimeout).toHaveBeenCalledWith(9)
      expect(cancelAnimationFrame).toHaveBeenCalledWith(7)
    },
  )

  it('does not reposition a drawer opened from the main task row', () => {
    renderToStaticMarkup(<TtsJobItemList detail={detail} />)
    expect(hooks.effects[0]?.()).toBeUndefined()
  })
})

it('toggles main-row execution history through the left arrow and spans all seven columns', () => {
  function renderTable() {
    hooks.captureState = true
    hooks.stateIndex = 0
    const table = TtsJobList({ jobs: [detail.job], detailHref: () => '/dashboard/tasks' })
    hooks.captureState = false
    return table
  }
  function findToggle(node: ReactNode): (() => void) | undefined {
    if (Array.isArray(node)) {
      for (const child of node) {
        const toggle = findToggle(child)
        if (toggle) return toggle
      }
      return undefined
    }
    if (!isValidElement<{ children?: ReactNode; onToggle?: () => void }>(node)) return undefined
    return node.props.onToggle ?? findToggle(node.props.children)
  }
  const table = renderTable()
  const toggle = findToggle(table)
  expect(toggle).toBeTypeOf('function')
  const collapsed = renderToStaticMarkup(table)
  expect(collapsed).not.toContain('aria-label="历次执行记录"')
  toggle?.()
  const expanded = renderToStaticMarkup(renderTable())
  expect(expanded).toContain('colSpan="7"')
  expect(expanded).toContain('aria-label="历次执行记录"')
  expect(expanded).toContain('aria-expanded="true" aria-controls="audio-task-attempts-attempt-1"')
  toggle?.()
  expect(renderToStaticMarkup(renderTable())).not.toContain('aria-label="历次执行记录"')
})
