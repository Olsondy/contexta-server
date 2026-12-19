import { describe, expect, it } from 'vitest'
import { cardReadingFingerprint } from '@/modules/card-reading-likes/domain'

const first = { position: 1, textEn: 'Tools help.', translationZh: '工具有帮助。' }
const second = { position: 2, textEn: 'People adapt.', translationZh: '人们会适应。' }
const reading = {
  title: { en: 'Digital Tools', zh: '数字工具' },
  paragraphs: [first, second],
  targetOccurrences: [{ paragraph: 1, text: 'Tools' }],
}

describe('card reading fingerprint (ADR 0097)', () => {
  it('is a stable hex digest that ignores paragraph order and audio', () => {
    const fingerprint = cardReadingFingerprint(reading)
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(
      cardReadingFingerprint({
        ...reading,
        paragraphs: [...reading.paragraphs].reverse(),
        audioAssetId: 'audio-1',
      } as typeof reading),
    ).toBe(fingerprint)
  })

  it('changes when any reading text changes', () => {
    const fingerprint = cardReadingFingerprint(reading)
    const variants = [
      { ...reading, title: { ...reading.title, en: 'Digital tools' } },
      { ...reading, title: { ...reading.title, zh: '数码工具' } },
      {
        ...reading,
        paragraphs: [{ ...first, textEn: 'Tools helps.' }, second],
      },
      {
        ...reading,
        paragraphs: [{ ...first, translationZh: '工具很有帮助。' }, second],
      },
      { ...reading, targetOccurrences: [{ paragraph: 2, text: 'Tools' }] },
    ]
    for (const variant of variants) expect(cardReadingFingerprint(variant)).not.toBe(fingerprint)
  })
})
