import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ImportPreview } from '@/components/content-transfer/import-preview'
import type { PreviewWord } from '@/modules/content-transfer/import-contracts'
import {
  conflictText,
  inPreviewTab,
  previewTabs,
  wordAudioText,
} from '@/modules/content-transfer/preview-words'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/wordbooks/import/package',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/app/dashboard/actions/content-import', () => ({}))

function word(lemma: string, change: Partial<PreviewWord> = {}): PreviewWord {
  return {
    id: lemma,
    lemma,
    outcome: 'matched',
    source: [],
    previous: null,
    audio: [],
    issues: [],
    missingAudio: false,
    ...change,
  }
}
const clip = (slot: string, disposition: PreviewWord['audio'][number]['disposition']) => ({
  id: `${slot}-${disposition}`,
  slot,
  disposition,
})
const tabsOf = (item: PreviewWord) =>
  previewTabs.flatMap(([tab]) => (tab !== 'all' && inPreviewTab(item, tab) ? [tab] : []))

const mixed = word('amount', {
  audio: [
    clip('word.pronunciation.us', 'replaced'),
    clip('card.reading', 'replaced'),
    clip('word.pronunciation.uk', 'filled'),
  ],
})
const same = word('gauge', { audio: [clip('card.reading', 'unchanged')] })

it('keeps text and audio changes apart when a word has both kinds', () => {
  expect(tabsOf(mixed)).toEqual(['audio'])
  expect(wordAudioText(mixed)).toBe('替换 2 条，新增 1 条')
  expect(tabsOf({ ...mixed, outcome: 'updated' })).toEqual(['updated', 'audio'])
  expect(tabsOf(same)).toEqual(['unchanged'])
  expect(wordAudioText(same)).toBe('不变')
  const skipped = word('back', {
    outcome: 'skippedChanged',
    audio: [clip('card.reading', 'sourceChanged')],
    missingAudio: true,
  })
  expect(tabsOf(skipped)).toEqual(['skipped', 'missing'])
  expect(wordAudioText(skipped)).toBe('跳过 1 条，内容包缺少音频')
  expect(wordAudioText(word('plain'))).toBe('无音频')
})

it('names the audio of a conflict instead of its slot key', () => {
  const issue = 'amount card.reading：目标内容的朗读文本与音频不一致，已跳过'
  expect(conflictText(issue)).toBe('amount 词卡阅读：目标内容的朗读文本与音频不一致，已跳过')
  expect(conflictText(issue, 'amount')).toBe('词卡阅读：目标内容的朗读文本与音频不一致，已跳过')
  expect(conflictText('amount question.context:q-2：不一致')).toBe('amount 题目语境 q-2：不一致')
})

type Preview = ComponentProps<typeof ImportPreview>['preview']
const audioCounts = {
  bound: 3,
  filled: 1,
  replaced: 2,
  unchanged: 1,
  sourceChanged: 0,
  assetsReused: 0,
  objectsWritten: 3,
}
const preview = {
  book: { code: 'book', name: '测试词本', digest: 'digest', words: [mixed, same] },
  bookNames: [{ code: 'book', name: '测试词本' }],
  report: {
    words: { inserted: 0, matched: 2 },
    review: { inReview: 0, keptDraft: [] },
    audio: audioCounts,
    conflicts: [],
    wordbookAudio: [{ wordbookCode: 'book', ...audioCounts }],
    wordbookRevisions: [
      { wordbookCode: 'book', inserted: 0, updated: 0, matched: 2, skippedChanged: 0 },
    ],
  },
} as unknown as Preview

function render(props: Partial<ComponentProps<typeof ImportPreview>> = {}) {
  return renderToStaticMarkup(
    <ImportPreview id="package" preview={preview} query="" page={1} completed={[]} {...props} />,
  )
}
const tabText = (html: string) =>
  [...html.matchAll(/<a[^>]*role="tab"[^>]*>(.*?)<\/a>/gu)].map(([, text]) =>
    text?.replace(/<[^>]+>/gu, ''),
  )

it('shows only the categories the wordbook has, with their word counts', () => {
  const html = render()
  expect(tabText(html)).toEqual(['全部 2', '音频更新 1', '无变化 1'])
  expect(html).toContain('替换 2 条，新增 1 条')
  expect(html).not.toMatch(/补齐|未变/u)
})

it('keeps an empty category from the URL selected and the last page in range', () => {
  const empty = render({ rawTab: 'conflict' })
  expect(tabText(empty)).toContain('有冲突 0')
  expect(empty).toContain('没有符合条件的词条')
  expect(render({ page: 9 })).toContain('amount')
})
