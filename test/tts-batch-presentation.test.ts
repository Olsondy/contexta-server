import { describe, expect, it } from 'vitest'
import { ttsBatchOperation, ttsBatchTitle } from '@/modules/content/tts/batch-presentation'
import type { TtsJobBatchSummary } from '@/modules/content/tts/contracts'

const batch = (overrides: Partial<TtsJobBatchSummary> = {}): TtsJobBatchSummary => ({
  id: 'batch-id',
  scope: 'wordbook',
  wordbookId: 'wordbook-id',
  wordbookName: '托福·综合词汇',
  mode: 'replace',
  slotKeys: ['word.pronunciation.us'],
  requestedByName: '林老师',
  scopes: [],
  retryCount: 0,
  lastWord: null,
  wordCounts: { total: 240, succeeded: 240, failed: 0, pending: 0, running: 0, cancelled: 0 },
  ...overrides,
})

describe('audio batch drawer header', () => {
  it('titles a batch by its wordbook and lists the operation with its retries', () => {
    const replaced = batch({ retryCount: 35 })
    expect(ttsBatchTitle(replaced)).toBe('托福·综合词汇')
    expect(ttsBatchOperation(replaced)).toBe('替换单词美音 · 含 35 次重试')
    expect(ttsBatchOperation(batch())).toBe('替换单词美音')
  })

  it('moves the chosen member count from the title into the operation', () => {
    const members = batch({ scope: 'selection', mode: 'fill_missing', slotKeys: null })
    expect(ttsBatchTitle(members)).toBe('托福·综合词汇')
    expect(ttsBatchOperation(members)).toBe('补全音频 · 所选 240 个词条')
  })

  it('titles words chosen outside any wordbook by their count', () => {
    const chosen = batch({ scope: 'selection', wordbookId: null, wordbookName: null })
    expect(ttsBatchTitle(chosen)).toBe('所选 240 个词条')
    expect(ttsBatchOperation(chosen)).toBe('替换单词美音')
    expect(ttsBatchTitle(batch({ wordbookName: null }))).toBe('已删除的词本')
  })
})
