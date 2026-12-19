import { describe, expect, it } from 'vitest'
import {
  clearAgentHandoffDraft,
  readAgentHandoffDraft,
  saveAgentHandoffDraft,
} from '@/components/agent/agent-handoff-draft'
import {
  buildWordbookGenerationPrefill,
  selectWordbookGeneration,
  type WordbookGenerationPreview,
} from '@/modules/content/generation/wordbook-generation-handoff'

const words = Array.from({ length: 100 }, (_, index) => ({
  wordId: `word-${index}`,
  lemma: `lemma-${index}`,
}))
const preview: WordbookGenerationPreview = {
  unreadyWordIds: Array.from({ length: 160 }, (_, index) => `word-${index}`),
  generatingWordIds: ['word-150'],
  eligibleCount: 120,
  words,
}
const firstWord = { wordId: 'word-0', lemma: 'lemma-0' }

describe('wordbook content handoff selection', () => {
  it('takes the ordered first 100 and explains skipped and remaining members', () => {
    expect(selectWordbookGeneration(preview, [], false)).toEqual({
      words,
      skipped: 40,
      remaining: 20,
      disabledReason: null,
    })
  })

  it('filters mixed selections rather than falling back to automatic selection', () => {
    const eligible = { wordId: 'selected', lemma: 'chosen', eligible: true }
    expect(
      selectWordbookGeneration(preview, [eligible, { ...firstWord, eligible: false }], false),
    ).toMatchObject({ words: [eligible], skipped: 1, remaining: 0, disabledReason: null })
    expect(
      selectWordbookGeneration(preview, [{ ...firstWord, eligible: false }], false),
    ).toMatchObject({ words: [], skipped: 1, disabledReason: '没有可发起生成的未生成词条。' })
  })

  it('allows exactly 100, blocks 101 and blocks archived or empty wordbooks', () => {
    const selected = words.map((word) => ({ ...word, eligible: true }))
    expect(selectWordbookGeneration(preview, selected, false).disabledReason).toBeNull()
    expect(
      selectWordbookGeneration(
        preview,
        [...selected, { ...firstWord, eligible: true, wordId: '101' }],
        false,
      ).disabledReason,
    ).toContain('一次最多支持 100')
    expect(selectWordbookGeneration(preview, [], true).disabledReason).toContain('已归档')
    expect(
      selectWordbookGeneration({ ...preview, words: [], eligibleCount: 0 }, [], false)
        .disabledReason,
    ).toContain('没有可发起生成')
  })

  it.each(['手动新建词本', '方案创建词本'])(
    'carries authoritative scope and every word for %s',
    (wordbookName) => {
      const text = buildWordbookGenerationPrefill({
        wordbookName,
        purposeName: '学术阅读',
        themeName: '综合语境',
        scenes: ['留学生活', '数据与趋势'],
        words,
      })
      expect(text).toContain(`加入已有词本「${wordbookName}」，不要新建词本`)
      expect(text).toContain('学习用途：学术阅读')
      expect(text).toContain('沿用「综合语境」')
      expect(text).toContain('留学生活、数据与趋势')
      expect(text).toContain(words.map((word) => word.lemma).join('\n'))
      expect(text).toContain('不要推荐、增加或替换其他单词')
      expect(text).toContain('如还需确认')
      expect(text).not.toContain('10 题')
    },
  )
})

describe('unsent assistant handoff storage', () => {
  function storage() {
    const values = new Map<string, string>()
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
    }
  }

  it('isolates accounts, conversations and tabs, retaining edits through refresh until send', () => {
    const tab = storage()
    const otherTab = storage()
    saveAgentHandoffDraft(tab, 'owner', 'conversation', 'full word list')
    expect(readAgentHandoffDraft(tab, 'other-owner', 'conversation')).toBeNull()
    expect(readAgentHandoffDraft(tab, 'owner', 'other-conversation')).toBeNull()
    expect(readAgentHandoffDraft(otherTab, 'owner', 'conversation')).toBeNull()
    expect(readAgentHandoffDraft(tab, 'owner', 'conversation')).toBe('full word list')
    saveAgentHandoffDraft(tab, 'owner', 'conversation', 'edited word list')
    expect(readAgentHandoffDraft(tab, 'owner', 'conversation')).toBe('edited word list')
    saveAgentHandoffDraft(tab, 'owner', 'conversation', '')
    expect(readAgentHandoffDraft(tab, 'owner', 'conversation')).toBe('')
    clearAgentHandoffDraft(tab, 'owner', 'conversation')
    expect(readAgentHandoffDraft(tab, 'owner', 'conversation')).toBeNull()
  })
})
