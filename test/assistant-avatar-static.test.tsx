import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { AssistantAvatar } from '@/components/agent/assistant-avatar'
import { assistantAvatarStill } from '@/components/agent/avatar/playback'

const hooks = vi.hoisted(() => ({ frame: undefined as unknown, state: vi.fn(), effect: vi.fn() }))
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      hooks.state(initial)
      return [hooks.frame, vi.fn()]
    },
    useEffect: hooks.effect,
  }
})

it('renders the default static SVG on the first render even if an animated frame was retained', () => {
  hooks.frame = assistantAvatarStill('input')
  const html = renderToStaticMarkup(<AssistantAvatar state="idle" />)
  const still = assistantAvatarStill('idle')
  expect(html).toContain(`d="${still.bodyPath}"`)
  for (const eye of still.eyes) {
    expect(html).toContain(`transform="${eye.matrix}"`)
  }
  expect(hooks.state).not.toHaveBeenCalled()
  expect(hooks.effect).not.toHaveBeenCalled()
})
