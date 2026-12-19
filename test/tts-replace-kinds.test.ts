import { describe, expect, it } from 'vitest'
import { replaceKindSelection } from '@/components/tts-replace-kind-fields'
import { summarizeAudioKinds } from '@/modules/content/generation/tts-capabilities'

const us = { slotKey: 'word.pronunciation.us', accent: 'american' } as const
const reading = { slotKey: 'card.reading', accent: 'american' } as const
const question = { slotKey: 'question.context', accent: 'british' } as const

describe('replacing audio by kind', () => {
  it('counts revisions per kind and lists only kinds some revision needs', () => {
    expect(summarizeAudioKinds([[us, reading], [us, reading, question], []])).toEqual([
      { slotKey: 'word.pronunciation.us', count: 2, accents: ['american'] },
      { slotKey: 'card.reading', count: 2, accents: ['american'] },
      { slotKey: 'question.context', count: 1, accents: ['british'] },
    ])
  })

  it('needs a chosen kind in scope and a default voice for its accent', () => {
    const summary = summarizeAudioKinds([[us, reading, question]])
    const service = {
      mode: 'service',
      providerName: 'Fish Audio',
      takeAware: true,
      voices: { american: '美式英语 · s3-pro-free' },
    } as const
    expect(
      replaceKindSelection(summary, ['word.pronunciation.us', 'word.pronunciation.uk'], service),
    ).toEqual({ slotKeys: ['word.pronunciation.us'], accents: ['american'], ready: true })
    expect(replaceKindSelection(summary, [], service).ready).toBe(false)
    expect(replaceKindSelection(summary, ['question.context'], service).ready).toBe(false)
    expect(
      replaceKindSelection(summary, ['word.pronunciation.us'], { mode: 'unavailable' }).ready,
    ).toBe(false)
  })
})
