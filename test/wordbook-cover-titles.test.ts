import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RenderFontUnavailableError, setRenderFontOverridesForTest } from '@/lib/render-fonts'
import { readTitledWordbookCover } from '@/modules/content/wordbook-cover-http'
import {
  coverWordbookNameSchema,
  coverWordbookTitleEnSchema,
  getWordbookCover,
  missingCoverGlyphs,
  renderTitledWordbookCover,
  titledCoverHash,
} from '@/modules/content/wordbook-cover-titles'
import { testRenderFontOverrides } from './setup-render-fonts'

vi.mock('@/db/client', () => ({ db: {} }))

const wordbookId = randomUUID()
const titles = { name: '雅思词汇·数据与趋势', titleEn: 'IELTS Vocabulary: Data and Trends' }

async function lowerHalfDifference(a: Buffer, b: Buffer) {
  const lower = async (bytes: Buffer) => {
    const { width, height } = await sharp(bytes).metadata()
    const top = Math.round(height * 0.55)
    return sharp(bytes)
      .extract({ left: 0, top, width, height: height - top })
      .raw()
      .toBuffer()
  }
  const [left, right] = await Promise.all([lower(a), lower(b)])
  let total = 0
  for (let index = 0; index < left.length; index += 1) {
    total += Math.abs((left[index] ?? 0) - (right[index] ?? 0))
  }
  return total / left.length
}

describe('titled wordbook covers (ADR 0101 §4–§6)', () => {
  afterEach(() => setRenderFontOverridesForTest(testRenderFontOverrides))

  it('titles the display and card images but keeps the thumbnail untitled', () => {
    const cover = getWordbookCover({ wordbookId, coverPresetKey: 'arch-book', ...titles })
    const hash = titledCoverHash('arch-book', titles)
    expect(cover.url).toBe(`/wordbook-covers/titled/${wordbookId}/cover-${hash}.webp`)
    expect(cover.cardUrl).toBe(`/wordbook-covers/titled/${wordbookId}/card-${hash}.webp`)
    expect(cover.thumbnailUrl).toBe('/wordbook-covers/arch-book-thumb.webp')

    expect(
      titledCoverHash('arch-book', {
        ...titles,
        titleEn: ' IELTS  Vocabulary:   Data and Trends ',
      }),
    ).toBe(hash)
    for (const changed of [
      titledCoverHash('armillary-sphere', titles),
      titledCoverHash('arch-book', { ...titles, name: '托福词汇·数据与趋势' }),
      titledCoverHash('arch-book', { ...titles, titleEn: null }),
    ]) {
      expect(changed).not.toBe(hash)
    }
    expect(
      getWordbookCover({ wordbookId, coverPresetKey: 'arch-book', name: ' ', titleEn: null }).url,
    ).toBe('/wordbook-covers/arch-book.webp')
  })

  it('serves the current titles as an immutable WebP and rejects stale or malformed URLs', async () => {
    const load = vi.fn(async () => ({ coverPresetKey: 'arch-book', ...titles }))
    const hash = titledCoverHash('arch-book', titles)
    const ok = await readTitledWordbookCover(wordbookId, `card-${hash}.webp`, load)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const meta = await sharp(Buffer.from(await ok.arrayBuffer())).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 420, 600])

    const stale = titledCoverHash('arch-book', { ...titles, name: '旧名称' })
    for (const [id, file] of [
      [wordbookId, `card-${stale}.webp`],
      [wordbookId, `thumb-${hash}.webp`],
      [wordbookId, `card-${hash}.png`],
      ['not-a-uuid', `card-${hash}.webp`],
    ] as const) {
      const response = await readTitledWordbookCover(id, file, load)
      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    expect(
      (await readTitledWordbookCover(wordbookId, `card-${hash}.webp`, async () => null)).status,
    ).toBe(404)
  })

  it('prints titles of any length only on the blank upper half', async () => {
    for (const variant of ['cover', 'card'] as const) {
      const untitled = await renderTitledWordbookCover(
        'vintage-luggage',
        { name: '', titleEn: null },
        variant,
      )
      for (const extreme of [
        titles,
        {
          name: '大学英语核心高频词汇精选',
          titleEn: 'Essential Academic Reading & Writing Set for Graduate Study',
        },
        {
          name: '超长名称'.repeat(10),
          titleEn: `${'Supercalifragilistic'.repeat(4)} ${'word '.repeat(40)}`,
        },
      ]) {
        const titled = await renderTitledWordbookCover('vintage-luggage', extreme, variant)
        const meta = await sharp(titled).metadata()
        expect([meta.format, meta.width]).toEqual(['webp', variant === 'cover' ? 1008 : 420])
        expect(await lowerHalfDifference(titled, untitled)).toBeLessThan(1)
      }
    }
  })

  it('limits titles and rejects characters the cover fonts cannot draw', () => {
    expect(missingCoverGlyphs(titles.name, 'name')).toEqual([])
    expect(missingCoverGlyphs(titles.titleEn, 'titleEn')).toEqual([])
    expect(missingCoverGlyphs('雅思', 'titleEn')).toEqual(['雅', '思'])

    expect(coverWordbookNameSchema.safeParse('大学英语核心高频词汇精选').success).toBe(true)
    expect(coverWordbookNameSchema.safeParse('大学英语核心高频词汇精选集').success).toBe(false)
    expect(coverWordbookNameSchema.safeParse('𪚥词汇').success).toBe(false)
    expect(coverWordbookTitleEnSchema.parse('  IELTS   Vocabulary ')).toBe('IELTS Vocabulary')
    expect(coverWordbookTitleEnSchema.safeParse('a'.repeat(64)).success).toBe(true)
    expect(coverWordbookTitleEnSchema.safeParse('a'.repeat(65)).success).toBe(false)
    expect(coverWordbookTitleEnSchema.safeParse('IELTS 词汇').success).toBe(false)
  })

  it('fails closed when the render fonts are not installed (ADR 0119)', async () => {
    setRenderFontOverridesForTest({ 'cjk-bold': 'missing/tsanger-yuyang-W05-700.woff2' })

    expect(() => missingCoverGlyphs('雅思', 'name')).toThrow(RenderFontUnavailableError)
    expect(() => coverWordbookNameSchema.safeParse('雅思词汇')).toThrow(RenderFontUnavailableError)

    const id = randomUUID()
    const hash = titledCoverHash('arch-book', titles)
    const response = await readTitledWordbookCover(id, `cover-${hash}.webp`, async () => ({
      coverPresetKey: 'arch-book',
      ...titles,
    }))
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})
