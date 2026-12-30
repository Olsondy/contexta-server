import { describe, expect, it } from 'vitest'
import { audioMenuItems } from '@/components/audio-menu-items'
import { splitAudioPackageRows } from '@/modules/content/tts/audio-package-scope'

const idle = {
  permitted: true,
  selected: 0,
  selectedHasContent: false,
  selectedGenerating: false,
  fillCount: 0,
  replaceCount: 0,
  filteredHasContent: true,
  canImport: true,
  upload: { uploading: false, progress: null },
}

describe('audio menu', () => {
  it('keeps export, import and records available without a selection', () => {
    expect(audioMenuItems(idle)).toEqual([
      { action: 'export', label: '导出待配音文本…', reason: undefined },
      { action: 'import', label: '导入配音包' },
      { action: 'records', label: '配音包记录' },
    ])
    expect(audioMenuItems({ ...idle, permitted: false })).toEqual([])
  })

  it.each([
    [null, '准备上传…'],
    [37, '上传中 37%'],
  ])('explains why the import item is disabled while uploading (%s)', (progress, reason) => {
    expect(audioMenuItems({ ...idle, upload: { uploading: true, progress } })).toContainEqual({
      action: 'import',
      label: '导入配音包',
      reason,
    })
  })

  it('uses the selected content for counts and to explain unavailable operations', () => {
    const selected = { ...idle, selected: 12, selectedHasContent: true }
    expect(audioMenuItems({ ...selected, fillCount: 3, replaceCount: 12 }).slice(0, 2)).toEqual([
      { action: 'fill', label: '补全音频（3）', reason: undefined },
      { action: 'replace', label: '替换音频（12）', reason: undefined },
    ])
    expect(audioMenuItems({ ...selected, replaceCount: 12 })[0]?.reason).toBe('已齐全')
    expect(audioMenuItems({ ...selected, selectedGenerating: true })[0]?.reason).toBe('生成中')
    expect(audioMenuItems({ ...selected, selectedGenerating: true })[1]?.reason).toBe('生成中')
    expect(audioMenuItems({ ...selected, selectedHasContent: false })[0]?.reason).toBe('无内容')
    expect(audioMenuItems({ ...selected, replaceCount: 12 })[2]?.reason).toBeUndefined()
  })
})

it('splits at 10,000 positions without separating a revision that fits in the next package', () => {
  const rows = Array.from({ length: 10_001 }, (_, index) => ({
    wordRevisionId: String(Math.floor(index / 3)),
    sourceText: 'word',
  }))
  const packages = splitAudioPackageRows(rows)
  expect(packages.map((pack) => pack.length)).toEqual([9_999, 2])
  expect(packages.flat()).toEqual(rows)
})
