import {
  type TtsContentSlotKey,
  ttsContentSlotLabels,
} from '@/modules/content/generation/tts-capabilities'

const accentLabels: Record<string, string> = { us: '美式', uk: '英式' }

/** An audio item's name as operators read it, e.g. "题目语境 · Q2 · 美式". */
export function ttsItemLabel(item: {
  slotKey: string
  contentRef: string | null
  accent: string
}): string {
  const slot = ttsContentSlotLabels[item.slotKey as TtsContentSlotKey] ?? item.slotKey
  const base =
    item.slotKey === 'question.context' && item.contentRef ? `${slot} · ${item.contentRef}` : slot
  // Pronunciation labels already name their accent.
  return item.slotKey.startsWith('word.pronunciation') || !accentLabels[item.accent]
    ? base
    : `${base} · ${accentLabels[item.accent]}`
}
