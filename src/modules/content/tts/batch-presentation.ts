import { ttsContentSlotLabels } from '@/modules/content/generation/tts-capabilities'
import type { TtsJobBatchSummary } from './contracts'

/** Where a batch's words came from: the wordbook, or the words someone chose. */
export function ttsBatchSource(batch: TtsJobBatchSummary): string {
  if (batch.scope === 'wordbook') return batch.wordbookName ?? '已删除的词本'
  const chosen = `所选 ${batch.wordCounts.total} 个词条`
  return batch.wordbookName ? `${batch.wordbookName} · ${chosen}` : chosen
}

/** What a batch asked for, e.g. "替换单词美音、词卡阅读" or "补全音频". */
export function ttsBatchAction(batch: TtsJobBatchSummary): string {
  if (batch.mode === 'fill_missing') return '补全音频'
  if (!batch.slotKeys?.length) return '替换音频'
  return `替换${batch.slotKeys.map((key) => ttsContentSlotLabels[key]).join('、')}`
}

/** The batch drawer's title: the wordbook, or the chosen words when they belong to none. */
export function ttsBatchTitle(batch: TtsJobBatchSummary): string {
  if (batch.scope === 'wordbook') return batch.wordbookName ?? '已删除的词本'
  return batch.wordbookName ?? `所选 ${batch.wordCounts.total} 个词条`
}

/**
 * What the batch did, for the drawer's "操作" entry, e.g. "替换单词美音 · 含 35 次重试". Members
 * chosen within a wordbook keep their count here, since the title names only the wordbook.
 */
export function ttsBatchOperation(batch: TtsJobBatchSummary): string {
  return [
    ttsBatchAction(batch),
    batch.scope === 'selection' && batch.wordbookName
      ? `所选 ${batch.wordCounts.total} 个词条`
      : null,
    batch.retryCount > 0 ? `含 ${batch.retryCount} 次重试` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Word progress in the shape the audio progress bar reads. */
export function ttsBatchWordCounts(batch: TtsJobBatchSummary) {
  const { succeeded, failed, running, pending, cancelled } = batch.wordCounts
  return { succeeded, failed, running, queued: pending, cancelled }
}
