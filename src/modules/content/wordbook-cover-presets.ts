import { z } from 'zod'

/** Keys are immutable after launch: a replacement image must receive a new key (ADR 0101 §7). */
export const wordbookCoverPresetKeys = [
  'arch-book',
  'armillary-sphere',
  'vintage-luggage',
  'lamp-mug',
  'brass-scale',
  'glass-prism',
  'fountain-pen',
  'chess-pieces',
  'arch-colonnade',
  'leather-folio',
  'wax-letter',
  'round-table',
  'potted-olive',
  'optical-lens',
  'brass-weights',
  'ceramic-bowl',
] as const

export const wordbookCoverPresetKeySchema = z.enum(wordbookCoverPresetKeys, {
  error: '请选择有效的预设封面',
})
export type WordbookCoverPresetKey = z.infer<typeof wordbookCoverPresetKeySchema>

/** Title colour printed on the blank upper half: light ink on dark covers, dark ink on light ones. */
export type WordbookCoverTitleTone = 'light' | 'dark'

const presets: Record<
  WordbookCoverPresetKey,
  { label: string; titleTone: WordbookCoverTitleTone }
> = {
  'arch-book': { label: '拱窗书页', titleTone: 'dark' },
  'armillary-sphere': { label: '黄铜浑天', titleTone: 'dark' },
  'vintage-luggage': { label: '行囊与伞', titleTone: 'dark' },
  'lamp-mug': { label: '夜灯书桌', titleTone: 'dark' },
  'brass-scale': { label: '黄铜天平', titleTone: 'dark' },
  'glass-prism': { label: '折光棱镜', titleTone: 'dark' },
  'fountain-pen': { label: '钢笔墨水', titleTone: 'dark' },
  'chess-pieces': { label: '双棋对弈', titleTone: 'dark' },
  'arch-colonnade': { label: '石拱长廊', titleTone: 'dark' },
  'leather-folio': { label: '皮质手账', titleTone: 'dark' },
  'wax-letter': { label: '火漆信笺', titleTone: 'dark' },
  'round-table': { label: '木桌对谈', titleTone: 'dark' },
  'potted-olive': { label: '陶盆绿植', titleTone: 'dark' },
  'optical-lens': { label: '机械镜头', titleTone: 'dark' },
  'brass-weights': { label: '黄铜砝码', titleTone: 'dark' },
  'ceramic-bowl': { label: '陶碗柑橘', titleTone: 'dark' },
}

export function wordbookCoverTitleTone(key: WordbookCoverPresetKey) {
  return presets[key].titleTone
}

/** Every new wordbook gets one random preset; the database stores the key without a default. */
export function pickRandomWordbookCoverPresetKey(): WordbookCoverPresetKey {
  return (
    wordbookCoverPresetKeys[Math.floor(Math.random() * wordbookCoverPresetKeys.length)] ??
    wordbookCoverPresetKeys[0]
  )
}

export function getWordbookCoverPreset(key: WordbookCoverPresetKey) {
  return {
    key,
    label: presets[key].label,
    url: `/wordbook-covers/${key}.webp`,
    thumbnailUrl: `/wordbook-covers/${key}-thumb.webp`,
    cardUrl: `/wordbook-covers/${key}-card.webp`,
  }
}

export type WordbookCoverDto = ReturnType<typeof getWordbookCoverPreset>
export const wordbookCoverPresets = wordbookCoverPresetKeys.map(getWordbookCoverPreset)

/** Titles are printed on the cover, so they stay short (ADR 0101 §5). */
export const WORDBOOK_NAME_MAX_LENGTH = 12
export const WORDBOOK_TITLE_EN_MAX_LENGTH = 64

export function normalizedWordbookTitleEn(titleEn: string | null | undefined) {
  const title = titleEn?.trim().replace(/\s+/g, ' ')
  return title ? title : null
}

/** Counted by Unicode character, so punctuation such as `·` is one character. */
export const wordbookNameSchema = z
  .string()
  .trim()
  .min(1, '请输入词本名称')
  .refine(
    (name) => Array.from(name).length <= WORDBOOK_NAME_MAX_LENGTH,
    `词本名称最多 ${WORDBOOK_NAME_MAX_LENGTH} 个字`,
  )

export const wordbookTitleEnSchema = z
  .string()
  .transform((title) => normalizedWordbookTitleEn(title) ?? '')
  .pipe(
    z
      .string()
      .min(1, '请输入英文标题')
      .max(WORDBOOK_TITLE_EN_MAX_LENGTH, `英文标题最多 ${WORDBOOK_TITLE_EN_MAX_LENGTH} 个字符`),
  )
