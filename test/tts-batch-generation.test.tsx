import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TtsBatchGenerationButton } from '@/components/tts-batch-generation-button'
import type { TtsAccentRequirement } from '@/modules/content/generation/tts-capabilities'
import type { ActiveTtsExecutionPreview } from '@/modules/content/tts/contracts'

vi.mock('@/app/dashboard/actions/tts', () => ({ createManualTtsJobAction: vi.fn() }))
// Expose the confirmation's form content without requiring a browser to open its portal.
vi.mock('@/components/action-buttons', () => ({
  AlertConfirmButton: ({
    children,
    confirmDisabled,
    confirmLabel,
  }: {
    children: ReactNode
    confirmDisabled: boolean
    confirmLabel: string
  }) => (
    <form>
      {children}
      <button type="submit" disabled={confirmDisabled}>
        {confirmLabel}
      </button>
    </form>
  ),
}))

const americanOnly: ActiveTtsExecutionPreview = {
  mode: 'service',
  providerName: 'Local',
  takeAware: true,
  voices: { american: 'Reader' },
}

function render(requiredAccents: TtsAccentRequirement[], execution: ActiveTtsExecutionPreview) {
  return renderToStaticMarkup(
    createElement(TtsBatchGenerationButton, {
      revisionIds: ['11111111-1111-4111-8111-111111111111'],
      triggerLabel: '补全音频',
      requiredAccents,
      execution,
    }),
  )
}

describe('batch audio generation', () => {
  it('uses the configured voice without offering a service or voice choice', () => {
    const html = render(['american'], americanOnly)
    expect(html).toContain('Local')
    expect(html).toContain('Reader')
    expect(html).not.toContain('ttsProviderVersionId')
    expect(html).toContain('<button type="submit">开始生成</button>')
  })
  it('still fills the covered accent when another accent has no usable voice', () => {
    const html = render(['american', 'british'], americanOnly)
    expect(html).toContain('无可用音色')
    expect(html).toContain('<button type="submit">开始生成</button>')
  })
  it('cannot submit when no needed accent has a default voice or no service is active', () => {
    for (const html of [
      render(['british'], americanOnly),
      render(['american'], { mode: 'unavailable' }),
    ]) {
      expect(html).toContain('<button type="submit" disabled="">开始生成</button>')
    }
  })
  it('uses mock audio when the environment switch is on', () => {
    const html = render(['american', 'british'], { mode: 'fake' })
    expect(html).toContain('模拟音频')
    expect(html).toContain('<button type="submit">开始生成</button>')
  })
})
