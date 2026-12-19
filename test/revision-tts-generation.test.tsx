import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RevisionTtsPanel } from '@/components/revision-tts-panel'
import type { ActiveTtsExecutionPreview, RevisionAudioItem } from '@/modules/content/tts/contracts'

vi.mock('@/app/dashboard/actions/tts', () => ({ createManualTtsForRevisionAction: vi.fn() }))
// Expose the confirmation's form content without requiring a browser to open its portal.
vi.mock('@/components/action-buttons', () => ({
  AlertConfirmButton: ({
    children,
    confirmDisabled,
    confirmLabel,
    title,
    triggerLabel,
    triggerDisabled,
  }: {
    children: ReactNode
    confirmDisabled: boolean
    confirmLabel: string
    title: string
    triggerLabel: string
    triggerDisabled?: boolean
  }) => (
    <>
      <button type="button" disabled={triggerDisabled}>
        {triggerLabel}
      </button>
      <form>
        <h2>{title}</h2>
        {children}
        <button type="submit" disabled={confirmDisabled}>
          {confirmLabel}
        </button>
      </form>
    </>
  ),
}))

const american: RevisionAudioItem = {
  accent: 'american',
  slotKey: 'word.pronunciation.us',
  slotInstanceKey: 'word.pronunciation.us',
  contentRef: null,
  label: '单词美音',
  sourceText: 'test',
  status: 'missing',
  audioAssetId: null,
  playbackPath: null,
  error: null,
}
const british: RevisionAudioItem = {
  ...american,
  accent: 'british',
  slotKey: 'word.pronunciation.uk',
  slotInstanceKey: 'word.pronunciation.uk',
}
const americanOnly: ActiveTtsExecutionPreview = {
  mode: 'service',
  providerName: 'Speech',
  takeAware: false,
  voices: { american: 'Reader' },
}
const bothAccents: ActiveTtsExecutionPreview = {
  ...americanOnly,
  voices: { american: 'Reader', british: 'Reader' },
}
function render(
  items: RevisionAudioItem[],
  execution: ActiveTtsExecutionPreview = americanOnly,
  canGenerate = true,
) {
  return renderToStaticMarkup(
    createElement(RevisionTtsPanel, {
      wordId: 'word',
      revisionId: 'revision',
      state: { configured: true, autoGenerateByDefault: false, items, latestJob: null },
      execution,
      canGenerate,
    }),
  )
}

/** The markup of one confirmation dialog, from its title to the end of its form. */
function dialog(html: string, title: string): string {
  const start = html.indexOf(title)
  expect(start).toBeGreaterThan(-1)
  return html.slice(start, html.indexOf('</form>', start))
}

describe('revision audio generation', () => {
  it('shows the active service and configured voice without a voice picker', () => {
    const fill = dialog(render([american]), '补全当前版本音频？')
    expect(fill).toContain('Speech')
    expect(fill).toContain('Reader')
    expect(fill).not.toContain('ttsProviderVersionId')
    expect(fill).not.toContain('VoiceVersionId')
    expect(fill).toContain('<button type="submit">开始补全</button>')
  })
  it('shows an accent without a usable voice and allows filling the other accent', () => {
    const fill = dialog(render([american, british]), '补全当前版本音频？')
    expect(fill).toContain('无可用音色')
    expect(fill).not.toContain('默认音色')
    expect(fill).toContain('<button type="submit">开始补全</button>')
  })
  it('links to accent voice settings when the slot has no usable voice', () => {
    const html = render([{ ...american, status: 'succeeded', audioAssetId: 'asset' }, british])
    const britishRow = dialog(html, '生成这条音频？')
    expect(britishRow).toContain('name="slotInstanceKey" value="word.pronunciation.uk"')
    expect(britishRow).toContain('系统参数 · 口音音色')
    expect(britishRow).toContain('systemTab=editable#audio-accent-voices')
    expect(britishRow).toContain('<button type="submit" disabled="">开始生成</button>')
    expect(html).toContain('<button type="button">替换</button>')
    expect(html).toContain('<button type="button">生成</button>')
  })
  it('points replacements to accent voice settings when the service repeats its audio', () => {
    const replace = dialog(
      render([{ ...american, status: 'succeeded', audioAssetId: 'asset' }]),
      '替换这条音频？',
    )
    expect(replace).toContain('请先在系统参数修改口音音色')
    expect(replace).not.toContain('默认音色')
    const takeAware = dialog(
      render([{ ...american, status: 'succeeded', audioAssetId: 'asset' }], {
        ...americanOnly,
        takeAware: true,
      }),
      '替换这条音频？',
    )
    expect(takeAware).not.toContain('请先在系统参数修改口音音色')
  })
  it('offers one replace action, which replaces every slot until rows are chosen', () => {
    const html = render([{ ...american, status: 'succeeded', audioAssetId: 'asset' }])
    expect(html).toContain('<button type="button">替换全部音频</button>')
    expect(html).not.toContain('替换音频（')
    expect(html).not.toContain('清空选择')
    expect(html).toContain('aria-label="选择全部音频"')
  })
  it('uses mock audio for every accent when the environment switch is on', () => {
    const fill = dialog(render([american, british], { mode: 'fake' }), '补全当前版本音频？')
    expect(fill).toContain('模拟音频')
    expect(fill).toContain('<button type="submit">开始补全</button>')
  })
  it('cannot submit without an active voice service', () => {
    const fill = dialog(render([american], { mode: 'unavailable' }), '补全当前版本音频？')
    expect(fill).toContain('当前没有启用的语音服务')
    expect(fill).toContain('<button type="submit" disabled="">开始补全</button>')
  })
  it('offers to generate, not replace, a slot that has no audio yet', () => {
    const generate = dialog(render([american]), '生成这条音频？')
    expect(generate).toContain('<button type="submit">开始生成</button>')
    expect(generate).not.toContain('请先在系统参数修改口音音色')
    const html = render([american])
    expect(html).not.toContain('替换这条音频？')
    expect(html).toContain('<button type="button">生成</button>')
  })
  it('does not expose generation without permission', () => {
    expect(render([american], americanOnly, false)).not.toContain('<form>')
  })
  it('keeps other slots operable while one slot is being generated', () => {
    const html = render(
      [
        { ...american, status: 'running', audioAssetId: 'asset' },
        { ...british, status: 'missing' },
      ],
      bothAccents,
    )
    // The running slot waits for its job; the missing one can still be generated.
    expect(html).toContain('<button type="button" disabled="">替换</button>')
    expect(html).toContain('<button type="button">生成</button>')
    expect(dialog(html, '生成这条音频？')).toContain('value="word.pronunciation.uk"')
    // "Replace all" would skip the running slot, so only the fill action stays in the footer.
    expect(html).not.toContain('替换全部音频')
    expect(html).toContain('<button type="button">补全音频</button>')
  })
  it('leaves no footer action while every slot is being generated', () => {
    const html = render([{ ...american, status: 'running' }])
    expect(html).toContain('<button type="button" disabled="">生成</button>')
    expect(html).not.toContain('补全音频')
    expect(html).not.toContain('替换全部音频')
  })
})
