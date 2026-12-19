import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  wordbookCoverPresetKeySchema,
  wordbookCoverPresets,
  wordbookCoverTitleTone,
} from '@/modules/content/wordbook-cover-presets'
import manifest from '../resources/wordbook-covers/manifest.json'

describe('deployed wordbook cover assets', () => {
  it('ships master, full, card and thumbnail assets matching the source manifest', async () => {
    expect(manifest.items.length).toBeGreaterThanOrEqual(6)
    expect(wordbookCoverPresets).toHaveLength(manifest.items.length)
    expect(new Set(wordbookCoverPresets.map((cover) => cover.key)).size).toBe(manifest.items.length)
    for (const cover of wordbookCoverPresets) {
      const source = manifest.items.find((item) => item.id === cover.key)
      expect(source).toBeDefined()
      expect(source?.label).toBe(cover.label)
      expect(wordbookCoverTitleTone(cover.key)).toBe(source?.titleTone)
      for (const [filePath, variant] of [
        [`resources/wordbook-covers/${source?.master.file}`, source?.master],
        [`public${cover.url}`, source?.display],
        [`public${cover.cardUrl}`, source?.card],
        [`public${cover.thumbnailUrl}`, source?.thumbnail],
      ] as const) {
        const bytes = await readFile(filePath)
        expect(bytes.subarray(0, 4).toString()).toBe('RIFF')
        expect(bytes.subarray(8, 12).toString()).toBe('WEBP')
        expect(bytes.length).toBe(variant?.bytes)
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(variant?.sha256)
        expect((variant?.width ?? 0) / (variant?.height ?? 1)).toBe(0.7)
        expect(cover.label.length).toBeGreaterThan(0)
      }
    }
  })

  it.each(['', 'toefl', '../secret', 'https://example.com/image.png'])(
    'rejects unregistered preset %s',
    (key) => {
      expect(wordbookCoverPresetKeySchema.safeParse(key).success).toBe(false)
    },
  )
})
