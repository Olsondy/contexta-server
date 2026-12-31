import {
  ttsContentSlotKeys,
  ttsContentSlotLabels,
} from '@/modules/content/generation/tts-capabilities'
import type { PreviewWord } from './import-contracts'

/** Tabs of the import preview. A word can be in several: its text and its audio change separately. */
export const previewTabs = [
  ['all', '全部'],
  ['inserted', '新增'],
  ['updated', '内容更新'],
  ['audio', '音频更新'],
  ['skipped', '已跳过'],
  ['missing', '缺少音频'],
  ['conflict', '有冲突'],
  ['unchanged', '无变化'],
] as const
export type PreviewTab = (typeof previewTabs)[number][0]

const clipCount = (word: PreviewWord, disposition: PreviewWord['audio'][number]['disposition']) =>
  word.audio.filter((clip) => clip.disposition === disposition).length

export function inPreviewTab(word: PreviewWord, tab: PreviewTab): boolean {
  const audioChanges = clipCount(word, 'replaced') + clipCount(word, 'filled') > 0
  switch (tab) {
    case 'all':
      return true
    case 'inserted':
    case 'updated':
      return word.outcome === tab
    case 'audio':
      return audioChanges
    case 'skipped':
      return word.outcome === 'skippedChanged'
    case 'missing':
      return word.missingAudio
    case 'conflict':
      return word.issues.length > 0
    case 'unchanged':
      return word.outcome === 'matched' && !audioChanges && word.issues.length === 0
  }
}

/** Replaced and added clips, in the same words wherever an import reports its audio. */
export function audioChangeText({ replaced, filled }: { replaced: number; filled: number }) {
  return [replaced && `替换 ${replaced} 条`, filled && `新增 ${filled} 条`]
    .filter(Boolean)
    .join('，')
}

export function wordAudioText(word: PreviewWord): string {
  const skipped = clipCount(word, 'sourceChanged')
  return (
    [
      audioChangeText({
        replaced: clipCount(word, 'replaced'),
        filled: clipCount(word, 'filled'),
      }),
      skipped && `跳过 ${skipped} 条`,
      word.missingAudio && '内容包缺少音频',
    ]
      .filter(Boolean)
      .join('，') || (word.audio.length ? '不变' : '无音频')
  )
}

export function audioClipLabel(slot: string): string {
  const key = ttsContentSlotKeys.find((item) => slot === item || slot.startsWith(`${item}:`))
  if (!key) return slot
  return slot === key
    ? ttsContentSlotLabels[key]
    : `${ttsContentSlotLabels[key]} ${slot.split(':').at(-1)}`
}

const slotPattern =
  /\b(?:word\.pronunciation\.(?:us|uk)|card\.reading|question\.context)(?::[\w.-]+)?/gu

/** Conflicts come from the import script, which names the word first and audio by its slot key. */
export function conflictText(issue: string, lemma?: string): string {
  const text = issue.replace(slotPattern, audioClipLabel)
  return lemma && text.startsWith(lemma) ? text.slice(lemma.length).replace(/^[：\s]+/u, '') : text
}
