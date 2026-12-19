import 'server-only'
import { createHash } from 'node:crypto'
import path from 'node:path'
import * as fontkit from 'fontkit'
import sharp from 'sharp'
import type { z } from 'zod'
import {
  getWordbookCoverPreset,
  normalizedWordbookTitleEn,
  type WordbookCoverDto,
  type WordbookCoverPresetKey,
  wordbookCoverTitleTone,
  wordbookNameSchema,
  wordbookTitleEnSchema,
} from '@/modules/content/wordbook-cover-presets'

/** Bump whenever the layout below changes so every titled cover gets a new URL (ADR 0101 §4). */
export const WORDBOOK_COVER_RENDER_VERSION = 2

export const titledCoverVariants = {
  cover: { width: 1008, height: 1440, file: (key: string) => `${key}.webp`, quality: 85 },
  card: { width: 420, height: 600, file: (key: string) => `${key}-card.webp`, quality: 82 },
} as const
export type TitledCoverVariant = keyof typeof titledCoverVariants

export type WordbookCoverTitles = { name: string; titleEn: string | null }

const coverDirectory = path.join(process.cwd(), 'public/wordbook-covers')
const fontFiles = {
  name: path.join(process.cwd(), 'public/fonts/tsanger-yuyang/tsanger-yuyang-W05-700.woff2'),
  titleEn: path.join(process.cwd(), 'public/fonts/satoshi/satoshi-latin-700-normal.woff2'),
} as const
type TitleRole = keyof typeof fontFiles

const inks = { light: '#fbf8f0', dark: '#24292e' } as const

/**
 * Ratios of the cover width (top is a ratio of the height), taken from the mini program frame of
 * https://github.com/Olsondy/contexta-resources/blob/main/assets/server/prototypes/brand/final-art-review/index.html
 * where the cover is 170px wide.
 */
const layout = {
  top: 0.095,
  inset: 0.105,
  name: { size: 0.094, longSize: 0.076, lineHeight: 1.18, longLineHeight: 1.2, maxLines: 2 },
  titleEn: { size: 0.053, longSize: 0.048, lineHeight: 1.26, maxLines: 3, opacity: 0.8 },
  titleGap: 0.018,
  rule: { gap: 0.035, width: 0.094, height: 0.012, opacity: 0.45 },
  longName: 10,
  longTitleEn: 22,
}

/** Characters that must not begin a Chinese line. */
const noLineStart = new Set(Array.from('·、，。：；！？）》」』’”…'))

const fonts = new Map<TitleRole, fontkit.Font>()

function titleFont(role: TitleRole) {
  const cached = fonts.get(role)
  if (cached) return cached
  const opened = fontkit.openSync(fontFiles[role])
  if (!('layout' in opened)) throw new Error(`Expected a single font in ${fontFiles[role]}`)
  fonts.set(role, opened)
  return opened
}

/** Characters of `text` the cover font cannot draw; writes reject them (ADR 0101 §5). */
export function missingCoverGlyphs(text: string, role: TitleRole) {
  const font = titleFont(role)
  const missing = new Set<string>()
  for (const char of text) {
    const codePoint = char.codePointAt(0)
    if (codePoint === undefined || /\s/.test(char)) continue
    if (!font.hasGlyphForCodePoint(codePoint)) missing.add(char)
  }
  return [...missing]
}

function coverTitles(titles: WordbookCoverTitles) {
  const name = titles.name.trim()
  return name ? { name, titleEn: normalizedWordbookTitleEn(titles.titleEn) } : null
}

export function titledCoverHash(
  coverPresetKey: WordbookCoverPresetKey,
  titles: WordbookCoverTitles,
) {
  const normalized = coverTitles(titles)
  return createHash('sha256')
    .update(
      JSON.stringify([
        WORDBOOK_COVER_RENDER_VERSION,
        coverPresetKey,
        normalized?.name ?? '',
        normalized?.titleEn ?? '',
      ]),
    )
    .digest('hex')
    .slice(0, 16)
}

/**
 * Cover URLs for one wordbook: the display and card images carry the titles; the thumbnail stays
 * the untitled preset because small covers cannot show legible text (ADR 0101 §6).
 */
export function getWordbookCover(
  source: { wordbookId: string; coverPresetKey: WordbookCoverPresetKey } & WordbookCoverTitles,
): WordbookCoverDto {
  const preset = getWordbookCoverPreset(source.coverPresetKey)
  if (!coverTitles(source)) return preset
  const hash = titledCoverHash(source.coverPresetKey, source)
  const base = `/wordbook-covers/titled/${source.wordbookId}`
  return { ...preset, url: `${base}/cover-${hash}.webp`, cardUrl: `${base}/card-${hash}.webp` }
}

function textWidth(font: fontkit.Font, text: string, size: number) {
  return (font.layout(text).advanceWidth * size) / font.unitsPerEm
}

/**
 * Greedy line breaking over tokens (characters for Chinese, words for English). Lines beyond
 * `maxLines` are dropped and the last kept line ends with an ellipsis that still fits.
 */
function wrapTokens(
  font: fontkit.Font,
  tokens: string[],
  joiner: string,
  size: number,
  maxWidth: number,
  maxLines: number,
) {
  const fits = (parts: string[]) => textWidth(font, parts.join(joiner), size) <= maxWidth
  const lines: string[][] = []
  let line: string[] = []
  for (const token of tokens) {
    if (!line.length || fits([...line, token])) {
      line.push(token)
      continue
    }
    // Carry the previous character along so punctuation never opens a line.
    const carried = !joiner && noLineStart.has(token) && line.length > 1 ? line.splice(-1) : []
    lines.push(line)
    line = [...carried, token]
  }
  if (line.length) lines.push(line)
  if (lines.length <= maxLines) return lines.map((parts) => parts.join(joiner))

  const kept = lines.slice(0, maxLines)
  const last = [...(kept[maxLines - 1] ?? [])]
  while (last.length > 1 && !fits([...last.slice(0, -1), `${last.at(-1)}…`])) last.pop()
  kept[maxLines - 1] = [...last.slice(0, -1), `${last.at(-1) ?? ''}…`]
  return kept.map((parts) => parts.join(joiner))
}

/**
 * A Chinese name that needs two lines breaks at its `·` or space when both halves fit, dropping the
 * separator; otherwise it splits evenly so the second line is not a lone character.
 */
function chineseLines(font: fontkit.Font, name: string, size: number, maxWidth: number) {
  const chars = Array.from(name)
  const greedy = wrapTokens(font, chars, '', size, maxWidth, layout.name.maxLines)
  if (greedy.length !== 2 || greedy.some((line) => line.endsWith('…'))) return greedy
  const fits = (line: string) => textWidth(font, line, size) <= maxWidth
  const separator = chars.findIndex((char, index) => index > 0 && (char === '·' || char === ' '))
  if (separator > 0) {
    const halves = [chars.slice(0, separator).join(''), chars.slice(separator + 1).join('')]
    if (halves.every((line) => line && fits(line))) return halves
  }
  let split = Math.ceil(chars.length / 2)
  if (noLineStart.has(chars[split] ?? '')) split += 1
  const halves = [chars.slice(0, split).join(''), chars.slice(split).join('')]
  return halves.every((line) => line && fits(line)) ? halves : greedy
}

/** English words wider than a line are split into characters so they can still wrap. */
function englishTokens(font: fontkit.Font, title: string, size: number, maxWidth: number) {
  return title
    .split(' ')
    .flatMap((word) => (textWidth(font, word, size) > maxWidth ? Array.from(word) : [word]))
}

/**
 * Wraps the English title, then narrows the measure while the line count stays the same so the
 * last line is not a lone word.
 */
function englishLines(font: fontkit.Font, title: string, size: number, maxWidth: number) {
  const tokens = englishTokens(font, title, size, maxWidth)
  const wrap = (width: number) =>
    wrapTokens(font, tokens, ' ', size, width, layout.titleEn.maxLines)
  const lines = wrap(maxWidth)
  if (lines.length < 2 || lines.some((line) => line.endsWith('…'))) return lines
  let balanced = lines
  for (let width = maxWidth * 0.96; width > maxWidth * 0.5; width -= maxWidth * 0.04) {
    const narrower = wrap(width)
    if (narrower.length !== lines.length || narrower.some((line) => line.endsWith('…'))) break
    balanced = narrower
  }
  return balanced
}

/** One line of text as SVG glyph paths whose line box starts at `top`. */
function lineGlyphs(
  font: fontkit.Font,
  text: string,
  size: number,
  left: number,
  top: number,
  lineHeight: number,
) {
  const scale = size / font.unitsPerEm
  const contentHeight = (font.ascent - font.descent) * scale
  const baseline = top + (lineHeight - contentHeight) / 2 + font.ascent * scale
  const run = font.layout(text)
  let cursor = 0
  const paths: string[] = []
  run.glyphs.forEach((glyph, index) => {
    const position = run.positions[index]
    const d = glyph.path.toSVG()
    if (d && position) {
      const x = left + (cursor + position.xOffset) * scale
      const y = baseline - position.yOffset * scale
      paths.push(
        `<path transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(5)} ${(-scale).toFixed(5)})" d="${d}"/>`,
      )
    }
    cursor += position?.xAdvance ?? glyph.advanceWidth
  })
  return paths.join('')
}

function titleSvg(
  coverPresetKey: WordbookCoverPresetKey,
  titles: { name: string; titleEn: string | null },
  width: number,
  height: number,
) {
  const nameFont = titleFont('name')
  const titleEnFont = titleFont('titleEn')
  const left = width * layout.inset
  const maxWidth = width - left * 2
  const long =
    Array.from(titles.name).length > layout.longName ||
    (titles.titleEn?.length ?? 0) > layout.longTitleEn
  const ink = inks[wordbookCoverTitleTone(coverPresetKey)]

  const nameSize = width * (long ? layout.name.longSize : layout.name.size)
  const nameLineHeight = nameSize * (long ? layout.name.longLineHeight : layout.name.lineHeight)
  const nameLines = chineseLines(nameFont, titles.name, nameSize, maxWidth)
  let y = height * layout.top
  const name = nameLines
    .map((line, index) =>
      lineGlyphs(nameFont, line, nameSize, left, y + index * nameLineHeight, nameLineHeight),
    )
    .join('')
  y += nameLines.length * nameLineHeight

  let titleEn = ''
  if (titles.titleEn) {
    const size = width * (long ? layout.titleEn.longSize : layout.titleEn.size)
    const lineHeight = size * layout.titleEn.lineHeight
    const lines = englishLines(titleEnFont, titles.titleEn, size, maxWidth)
    y += width * layout.titleGap
    titleEn = `<g fill-opacity="${layout.titleEn.opacity}">${lines
      .map((line, index) =>
        lineGlyphs(titleEnFont, line, size, left, y + index * lineHeight, lineHeight),
      )
      .join('')}</g>`
    y += lines.length * lineHeight
  }

  const ruleHeight = width * layout.rule.height
  const rule = `<rect x="${left.toFixed(2)}" y="${(y + width * layout.rule.gap).toFixed(2)}" width="${(width * layout.rule.width).toFixed(2)}" height="${ruleHeight.toFixed(2)}" rx="${(ruleHeight / 2).toFixed(2)}" fill-opacity="${layout.rule.opacity}"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><g fill="${ink}">${name}${titleEn}${rule}</g></svg>`
}

/** Prints the Chinese name and the English title onto the blank upper half of a preset cover. */
export async function renderTitledWordbookCover(
  coverPresetKey: WordbookCoverPresetKey,
  titles: WordbookCoverTitles,
  variant: TitledCoverVariant,
) {
  const spec = titledCoverVariants[variant]
  const normalized = coverTitles(titles)
  const base = sharp(path.join(coverDirectory, spec.file(coverPresetKey)))
  const image = normalized
    ? base.composite([
        {
          input: Buffer.from(titleSvg(coverPresetKey, normalized, spec.width, spec.height)),
          left: 0,
          top: 0,
        },
      ])
    : base
  return image.webp({ quality: spec.quality, effort: 2 }).toBuffer()
}

function rejectMissingGlyphs(role: TitleRole) {
  return (text: string, context: z.RefinementCtx) => {
    const missing = missingCoverGlyphs(text, role)
    if (missing.length) {
      context.addIssue({
        code: 'custom',
        message: `封面字体无法显示「${missing.join('')}」，请换用其他字`,
      })
    }
  }
}

/** Write-side title schemas: length limits plus glyph coverage of the cover fonts (ADR 0101 §5). */
export const coverWordbookNameSchema = wordbookNameSchema.superRefine(rejectMissingGlyphs('name'))
export const coverWordbookTitleEnSchema = wordbookTitleEnSchema.superRefine(
  rejectMissingGlyphs('titleEn'),
)
