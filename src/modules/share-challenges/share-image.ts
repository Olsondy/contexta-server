import 'server-only'
import path from 'node:path'
import * as fontkit from 'fontkit'
import sharp from 'sharp'
import { logger } from '@/lib/logger'
import { ObjectStorageError, type ObjectStorageProvider } from '@/modules/object-storage'

/**
 * Bump whenever the layout below changes: every image key carries it, so a new layout renders new
 * objects instead of reusing old ones (ADR 0103 §2).
 */
export const SHARE_IMAGE_LAYOUT_VERSION = 1

/** WeChat share cards are 5:4 and accept PNG or JPEG only. */
export const shareImageSize = { width: 1000, height: 800 } as const

/** Signed URLs live for an hour, long enough for WeChat to fetch the card image. */
export const SHARE_IMAGE_URL_TTL_SECONDS = 3_600

/** The client waits at most 3 seconds for the share payload; the image gets half of that. */
export const SHARE_IMAGE_BUDGET_MS = 1_500

/** What a share image may show: the question only, never the sharer, exam or Wordbook. */
export type ShareImageContent = {
  /** The English context of the question; only the sentence holding the target is drawn. */
  context: string
  targetText: string
}

export type ShareImageRenderer = (content: ShareImageContent) => Promise<Uint8Array>

export function shareImageObjectKey(releaseItemId: string, questionId: string) {
  return `share-challenge-images/v${SHARE_IMAGE_LAYOUT_VERSION}/${releaseItemId}/${questionId}.png`
}

const fontFiles = {
  text: path.join(process.cwd(), 'public/fonts/satoshi/satoshi-latin-500-normal.woff2'),
  target: path.join(process.cwd(), 'public/fonts/satoshi/satoshi-latin-700-normal.woff2'),
  label: path.join(process.cwd(), 'public/fonts/tsanger-yuyang/tsanger-yuyang-W05-700.woff2'),
} as const
type FontRole = keyof typeof fontFiles

const fonts = new Map<FontRole, fontkit.Font>()
function font(role: FontRole) {
  const cached = fonts.get(role)
  if (cached) return cached
  const opened = fontkit.openSync(fontFiles[role])
  if (!('layout' in opened)) throw new Error(`Expected a single font in ${fontFiles[role]}`)
  fonts.set(role, opened)
  return opened
}

/**
 * Layout B (sentence card) of `contexta-resources/assets/client/prototypes/practice/challenge-share`,
 * scaled from its 212px-wide card image to 1000px.
 */
const scale = shareImageSize.width / 212
const layout = {
  paper: '#f1f2f0',
  ink: '#252825',
  padding: { top: 11 * scale, side: 12 * scale, bottom: 10 * scale },
  label: { text: '语境练习 · 非官方内容', size: 8 * scale, tracking: 0.06, color: '#695018' },
  mark: { size: 12 * scale, radius: 3 * scale, inset: 1.5 * scale },
  sentence: { gap: 7 * scale, sizes: [15.5, 14.5, 13.5, 12.5, 11.5].map((s) => s * scale) },
  lineHeight: 1.5,
  highlight: { fill: 'rgba(140,109,40,0.2)', radius: 2 * scale, pad: 2 * scale },
}

/** The Contexta context-lens mark in a 100×100 box (client `contexta-mark-context-lens.svg`). */
const lensMark =
  '<g fill="none" stroke="#fcf9e8" stroke-linecap="round" transform="matrix(1.12 0 0 1.12 -6 -6)"><path d="M69 26 A31 31 0 1 1 27 67" stroke-width="4.2"/></g><g fill="#fcf9e8" transform="matrix(1.12 0 0 1.12 -6 -6)"><circle cx="67" cy="34" r="3.4" opacity="0.42"/><circle cx="58" cy="43" r="4.5" opacity="0.62"/><circle cx="48" cy="53" r="5.6" opacity="0.82"/><circle cx="36" cy="65" r="7.2"/></g>'

type Segment = { text: string; target: boolean }
type Word = Segment[]
type PlacedLine = { glyphs: string; highlights: string; width: number }

function advance(role: FontRole, text: string, size: number, tracking = 0) {
  const f = font(role)
  const run = f.layout(text)
  return (run.advanceWidth * size) / f.unitsPerEm + tracking * size * run.glyphs.length
}

/** Glyph paths for one run whose baseline is at `baseline`; returns the advanced x. */
function drawRun(
  role: FontRole,
  text: string,
  size: number,
  x: number,
  baseline: number,
  tracking = 0,
) {
  const f = font(role)
  const unit = size / f.unitsPerEm
  const run = f.layout(text)
  let cursor = x
  const paths: string[] = []
  run.glyphs.forEach((glyph, index) => {
    const position = run.positions[index]
    const d = glyph.path.toSVG()
    if (d) {
      const gx = cursor + (position?.xOffset ?? 0) * unit
      const gy = baseline - (position?.yOffset ?? 0) * unit
      paths.push(
        `<path transform="translate(${gx.toFixed(2)} ${gy.toFixed(2)}) scale(${unit.toFixed(5)} ${(-unit).toFixed(5)})" d="${d}"/>`,
      )
    }
    cursor += (position?.xAdvance ?? glyph.advanceWidth) * unit + tracking * size
  })
  return { paths: paths.join(''), x: cursor }
}

/** The sentence of `context` that holds the target, so long passages still fit the card. */
export function shareImageSentence(context: string, targetText: string) {
  const sentences = Array.from(
    new Intl.Segmenter('en', { granularity: 'sentence' }).segment(context.trim()),
    (part) => part.segment.trim(),
  ).filter(Boolean)
  const target = targetText.trim().toLowerCase()
  return (
    (target && sentences.find((sentence) => sentence.toLowerCase().includes(target))) ??
    sentences[0] ??
    ''
  )
}

/** Splits the sentence into words whose segments mark where the target text sits. */
function sentenceWords(sentence: string, targetText: string): Word[] {
  const target = targetText.trim()
  const start = target ? sentence.toLowerCase().indexOf(target.toLowerCase()) : -1
  const end = start < 0 ? -1 : start + target.length
  const words: Word[] = []
  for (const match of sentence.matchAll(/\S+/gu)) {
    const from = match.index
    const text = match[0]
    const cuts = [0, start - from, end - from, text.length]
      .filter((cut) => cut >= 0 && cut <= text.length)
      .sort((a, b) => a - b)
    const word: Word = []
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const a = cuts[i] ?? 0
      const b = cuts[i + 1] ?? 0
      if (b > a) {
        word.push({ text: text.slice(a, b), target: from + a >= start && from + b <= end })
      }
    }
    words.push(word)
  }
  return words
}

/**
 * Lays out one line: target runs are bold with a rounded highlight that continues across the
 * spaces between target words, padded like the prototype's inline span.
 */
function placeLine(words: Word[], size: number, left: number, top: number): PlacedLine {
  const lineHeight = size * layout.lineHeight
  const text = font('text')
  const baseline =
    top +
    (lineHeight - ((text.ascent - text.descent) * size) / text.unitsPerEm) / 2 +
    (text.ascent * size) / text.unitsPerEm
  const pad = layout.highlight.pad
  const space = advance('text', ' ', size)
  const glyphs: string[] = []
  const rects: Array<[number, number]> = []
  let x = left
  let runStart: number | null = null
  const segments = words.flatMap((word, index) =>
    word.map((segment, at) => ({ ...segment, spaceBefore: index > 0 && at === 0 })),
  )
  segments.forEach((segment, index) => {
    const previous = segments[index - 1]
    if (segment.spaceBefore) {
      if (runStart !== null && !segment.target) {
        rects.push([runStart, x + pad])
        runStart = null
        x += pad
      }
      x += space
    }
    if (segment.target && runStart === null) {
      runStart = x
      x += pad
    } else if (!segment.target && runStart !== null && previous?.target) {
      rects.push([runStart, x + pad])
      runStart = null
      x += pad
    }
    const drawn = drawRun(segment.target ? 'target' : 'text', segment.text, size, x, baseline)
    glyphs.push(drawn.paths)
    x = drawn.x
  })
  if (runStart !== null) {
    rects.push([runStart, x + pad])
    x += pad
  }
  const radius = layout.highlight.radius
  const highlightTop = top + (lineHeight - size * 1.25) / 2
  const highlights = rects
    .map(
      ([from, to]) =>
        `<rect x="${from.toFixed(2)}" y="${highlightTop.toFixed(2)}" width="${(to - from).toFixed(2)}" height="${(size * 1.25).toFixed(2)}" rx="${radius.toFixed(2)}"/>`,
    )
    .join('')
  return { glyphs: glyphs.join(''), highlights, width: x - left }
}

function wrapWords(words: Word[], size: number, maxWidth: number) {
  const lines: Word[][] = []
  let line: Word[] = []
  for (const word of words) {
    if (line.length && placeLine([...line, word], size, 0, 0).width > maxWidth) {
      lines.push(line)
      line = [word]
    } else {
      line.push(word)
    }
  }
  if (line.length) lines.push(line)
  return lines
}

/**
 * Keeps at most `maxLines` lines around the target and marks what was cut with an ellipsis, so an
 * overlong sentence never hides the word the question is about.
 */
function clipLines(lines: Word[][], maxLines: number, size: number, maxWidth: number) {
  if (lines.length <= maxLines) return lines
  const targetLine = Math.max(
    0,
    lines.findIndex((line) => line.some((word) => word.some((segment) => segment.target))),
  )
  const start = Math.min(
    Math.max(0, targetLine - Math.floor((maxLines - 1) / 2)),
    lines.length - maxLines,
  )
  const kept = lines.slice(start, start + maxLines).map((line) => [...line])
  const ellipsis: Segment = { text: '…', target: false }
  if (start > 0) kept[0] = [[ellipsis], ...(kept[0] ?? [])]
  if (start + maxLines < lines.length) {
    const last = kept[maxLines - 1] ?? []
    const closed = (words: Word[]) => [...words.slice(0, -1), [...(words.at(-1) ?? []), ellipsis]]
    while (last.length > 1 && placeLine(closed(last), size, 0, 0).width > maxWidth) last.pop()
    kept[maxLines - 1] = closed(last)
  }
  return kept
}

function shareImageSvg(content: ShareImageContent) {
  const { width, height } = shareImageSize
  const { padding, label, mark } = layout
  const left = padding.side
  const maxWidth = width - padding.side * 2

  const labelFont = font('label')
  const labelBaseline =
    padding.top +
    mark.size / 2 +
    (((labelFont.ascent + labelFont.descent) / 2) * label.size) / labelFont.unitsPerEm
  const labelGlyphs = drawRun('label', label.text, label.size, left, labelBaseline, label.tracking)
  const markLeft = width - padding.side - mark.size
  const lens = mark.size - mark.inset * 2
  const markSvg = `<rect x="${markLeft.toFixed(2)}" y="${padding.top.toFixed(2)}" width="${mark.size.toFixed(2)}" height="${mark.size.toFixed(2)}" rx="${mark.radius.toFixed(2)}" fill="${layout.ink}"/><g transform="translate(${(markLeft + mark.inset).toFixed(2)} ${(padding.top + mark.inset).toFixed(2)}) scale(${(lens / 100).toFixed(5)})">${lensMark}</g>`

  const regionTop = padding.top + mark.size + layout.sentence.gap
  const regionHeight = height - padding.bottom - regionTop
  const words = sentenceWords(
    shareImageSentence(content.context, content.targetText),
    content.targetText,
  )
  const sizes = layout.sentence.sizes
  const smallest = sizes.at(-1) ?? sizes[0] ?? 0
  let size = smallest
  let lines: Word[][] = []
  for (const candidate of sizes) {
    const wrapped = wrapWords(words, candidate, maxWidth)
    if (wrapped.length * candidate * layout.lineHeight <= regionHeight || candidate === smallest) {
      size = candidate
      lines = wrapped
      break
    }
  }
  const lineHeight = size * layout.lineHeight
  lines = clipLines(lines, Math.floor(regionHeight / lineHeight), size, maxWidth)
  const top = regionTop + (regionHeight - lines.length * lineHeight) / 2
  const placed = lines.map((line, index) => placeLine(line, size, left, top + index * lineHeight))

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${layout.paper}"/><g fill="${label.color}">${labelGlyphs.paths}</g>${markSvg}<g fill="${layout.highlight.fill}">${placed.map((line) => line.highlights).join('')}</g><g fill="${layout.ink}">${placed.map((line) => line.glyphs).join('')}</g></svg>`
}

/** Draws the question's context sentence with the target highlighted, as a 1000×800 PNG. */
export const renderShareImage: ShareImageRenderer = async (content) =>
  sharp(Buffer.from(shareImageSvg(content)))
    .png({ palette: true, colors: 64, compressionLevel: 9 })
    .toBuffer()

export type ShareImagePublisher = (input: {
  releaseItemId: string
  questionId: string
  content: ShareImageContent
}) => Promise<string | null>

/**
 * Renders a question's share image once per layout version, stores it immutably and hands out a
 * signed URL. It answers within the budget or with null; a render still running keeps going so the
 * next share reuses its object.
 */
export function createShareImagePublisher(dependencies: {
  storage: () => Promise<ObjectStorageProvider>
  render?: ShareImageRenderer
  budgetMs?: number
}): ShareImagePublisher {
  const render = dependencies.render ?? renderShareImage
  const budgetMs = dependencies.budgetMs ?? SHARE_IMAGE_BUDGET_MS
  const inFlight = new Map<string, Promise<void>>()

  async function ensure(
    storage: ObjectStorageProvider,
    objectKey: string,
    content: ShareImageContent,
  ) {
    try {
      await storage.getMetadata({ bucketRole: 'media', objectKey })
      return
    } catch (error) {
      if (!(error instanceof ObjectStorageError && error.category === 'not_found')) throw error
    }
    await storage.putImmutable({
      bucketRole: 'media',
      objectKey,
      bytes: await render(content),
      mimeType: 'image/png',
    })
  }

  return async ({ releaseItemId, questionId, content }) => {
    const objectKey = shareImageObjectKey(releaseItemId, questionId)
    let timer: NodeJS.Timeout | undefined
    try {
      const storage = await dependencies.storage()
      let pending = inFlight.get(objectKey)
      if (!pending) {
        pending = ensure(storage, objectKey, content).finally(() => inFlight.delete(objectKey))
        inFlight.set(objectKey, pending)
        pending.catch((error: unknown) => {
          logger.warn({ err: error, objectKey }, 'share image could not be stored')
        })
      }
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), budgetMs)
      })
      if ((await Promise.race([pending, timedOut])) === 'timeout') {
        logger.warn({ objectKey, budgetMs }, 'share image missed its budget')
        return null
      }
      const access = await storage.presignGet({
        bucketRole: 'media',
        objectKey,
        expiresInSeconds: SHARE_IMAGE_URL_TTL_SECONDS,
      })
      return access.url
    } catch (error) {
      logger.warn({ err: error, objectKey }, 'share image is unavailable')
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}
