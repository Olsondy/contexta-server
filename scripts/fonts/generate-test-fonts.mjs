#!/usr/bin/env node
// Writes the synthetic TrueType fonts that stand in for the render fonts in tests (ADR 0119).
//
//   node scripts/fonts/generate-test-fonts.mjs
//
// The real render fonts are not distributed with the repository, so tests draw with these
// project-authored fonts instead (MIT, like the rest of the code). Every covered character is the
// same box glyph; the fonts only reproduce what the renderers and the title glyph checks rely on:
// which characters exist, plausible advances and vertical metrics. Characters outside the BMP are
// deliberately absent so the "cannot draw" checks keep a failing case.
//
// The cmap uses one format 13 subtable (ranges mapped to a single glyph) on platform 3 encoding 10,
// which fontkit reads first; that keeps tens of thousands of CJK code points to a few bytes.
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const outputDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../test/fixtures/fonts',
)

const unitsPerEm = 1000
const ascent = 800
const descent = -200

const glyph = { notdef: 0, space: 1, box: 2 }

/** Code point ranges per font: [first, last, glyph]. */
const latinRanges = [
  [0x20, 0x20, glyph.space],
  [0x21, 0x7e, glyph.box],
  [0xa0, 0xa0, glyph.space],
  [0xa1, 0xff, glyph.box],
  [0x2013, 0x2014, glyph.box],
  [0x2018, 0x2019, glyph.box],
  [0x201c, 0x201d, glyph.box],
  [0x2026, 0x2026, glyph.box],
]

const cjkRanges = [
  [0x20, 0x20, glyph.space],
  [0x21, 0x7e, glyph.box],
  [0xb7, 0xb7, glyph.box],
  [0x2014, 0x2014, glyph.box],
  [0x2018, 0x2019, glyph.box],
  [0x201c, 0x201d, glyph.box],
  [0x2026, 0x2026, glyph.box],
  [0x3000, 0x3000, glyph.space],
  [0x3001, 0x303f, glyph.box],
  [0x4e00, 0x9fff, glyph.box],
  [0xff01, 0xff5e, glyph.box],
]

const fonts = [
  {
    file: 'synthetic-latin.ttf',
    family: 'Contexta Synthetic Latin',
    advance: 560,
    box: { xMin: 40, yMin: 0, xMax: 520, yMax: 700 },
    ranges: latinRanges,
  },
  {
    file: 'synthetic-cjk.ttf',
    family: 'Contexta Synthetic CJK',
    advance: 1000,
    box: { xMin: 60, yMin: -80, xMax: 940, yMax: 780 },
    ranges: cjkRanges,
  },
]

function writer() {
  const bytes = []
  return {
    u8: (v) => bytes.push(v & 0xff),
    u16: (v) => bytes.push((v >> 8) & 0xff, v & 0xff),
    i16: (v) => {
      const u = v < 0 ? v + 0x10000 : v
      bytes.push((u >> 8) & 0xff, u & 0xff)
    },
    u32: (v) => bytes.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff),
    raw: (buffer) => bytes.push(...buffer),
    buffer: () => Buffer.from(bytes),
  }
}

function boxGlyph({ xMin, yMin, xMax, yMax }) {
  const w = writer()
  w.i16(1) // numberOfContours
  w.i16(xMin)
  w.i16(yMin)
  w.i16(xMax)
  w.i16(yMax)
  w.u16(3) // endPtsOfContours[0]
  w.u16(0) // instructionLength
  for (let point = 0; point < 4; point += 1) w.u8(0x01) // on-curve, 16-bit deltas
  const points = [
    [xMin, yMin],
    [xMin, yMax],
    [xMax, yMax],
    [xMax, yMin],
  ]
  let x = 0
  for (const [px] of points) {
    w.i16(px - x)
    x = px
  }
  let y = 0
  for (const [, py] of points) {
    w.i16(py - y)
    y = py
  }
  return w.buffer()
}

function nameTable(family) {
  const records = [
    [0, 'Copyright (c) Contexta contributors. Synthetic test font, MIT License.'],
    [1, family],
    [2, 'Regular'],
    [4, family],
    [5, 'Version 1.000'],
    [6, family.replaceAll(' ', '')],
    [13, 'MIT License. Box glyphs for automated tests only.'],
  ].map(([id, text]) => [id, Buffer.from(text, 'utf16le').swap16()])
  const w = writer()
  w.u16(0)
  w.u16(records.length)
  w.u16(6 + records.length * 12)
  let offset = 0
  for (const [id, text] of records) {
    w.u16(3) // Windows
    w.u16(1) // Unicode BMP
    w.u16(0x0409)
    w.u16(id)
    w.u16(text.length)
    w.u16(offset)
    offset += text.length
  }
  for (const [, text] of records) w.raw(text)
  return w.buffer()
}

function buildFont({ family, advance, box, ranges }) {
  const glyphs = [Buffer.alloc(0), Buffer.alloc(0), boxGlyph(box)]
  const advances = [advance, Math.round(advance / 2), advance]

  const glyf = writer()
  const loca = writer()
  let offset = 0
  for (const data of glyphs) {
    loca.u32(offset)
    glyf.raw(data)
    const padding = (4 - (data.length % 4)) % 4
    for (let index = 0; index < padding; index += 1) glyf.u8(0)
    offset += data.length + padding
  }
  loca.u32(offset)

  const head = writer()
  head.u32(0x00010000)
  head.u32(0x00010000) // fontRevision 1.0
  head.u32(0) // checksumAdjustment, patched below
  head.u32(0x5f0f3cf5)
  head.u16(0x000b) // baseline at y=0, lsb at x=0, integer ppem
  head.u16(unitsPerEm)
  for (let index = 0; index < 4; index += 1) head.u32(0) // created, modified
  head.i16(box.xMin)
  head.i16(box.yMin)
  head.i16(box.xMax)
  head.i16(box.yMax)
  head.u16(0) // macStyle
  head.u16(8) // lowestRecPPEM
  head.i16(2) // fontDirectionHint
  head.i16(1) // indexToLocFormat: long offsets
  head.i16(0)

  const hhea = writer()
  hhea.u32(0x00010000)
  hhea.i16(ascent)
  hhea.i16(descent)
  hhea.i16(0) // lineGap
  hhea.u16(advance)
  hhea.i16(0) // minLeftSideBearing
  hhea.i16(0) // minRightSideBearing
  hhea.i16(box.xMax)
  hhea.i16(1) // caretSlopeRise
  hhea.i16(0)
  hhea.i16(0)
  for (let index = 0; index < 5; index += 1) hhea.i16(0)
  hhea.u16(glyphs.length) // numberOfHMetrics

  const maxp = writer()
  maxp.u32(0x00010000)
  maxp.u16(glyphs.length)
  maxp.u16(4) // maxPoints
  maxp.u16(1) // maxContours
  maxp.u16(0)
  maxp.u16(0)
  maxp.u16(2) // maxZones
  for (let index = 0; index < 8; index += 1) maxp.u16(0)

  const hmtx = writer()
  advances.forEach((width, index) => {
    hmtx.u16(width)
    hmtx.i16(index === glyph.box ? box.xMin : 0)
  })

  const cmap = writer()
  cmap.u16(0)
  cmap.u16(1)
  cmap.u16(3)
  cmap.u16(10)
  cmap.u32(12)
  cmap.u16(13)
  cmap.u16(0)
  cmap.u32(16 + ranges.length * 12)
  cmap.u32(0)
  cmap.u32(ranges.length)
  for (const [first, last, id] of ranges) {
    cmap.u32(first)
    cmap.u32(last)
    cmap.u32(id)
  }

  const post = writer()
  post.u32(0x00030000)
  for (let index = 0; index < 7; index += 1) post.u32(0)

  const tables = {
    cmap: cmap.buffer(),
    glyf: glyf.buffer(),
    head: head.buffer(),
    hhea: hhea.buffer(),
    hmtx: hmtx.buffer(),
    loca: loca.buffer(),
    maxp: maxp.buffer(),
    name: nameTable(family),
    post: post.buffer(),
  }
  return assemble(tables)
}

function checksum(buffer) {
  const padded = Buffer.concat([buffer, Buffer.alloc((4 - (buffer.length % 4)) % 4)])
  let sum = 0
  for (let index = 0; index < padded.length; index += 4) {
    sum = (sum + padded.readUInt32BE(index)) >>> 0
  }
  return sum
}

function assemble(tables) {
  const tags = Object.keys(tables).sort()
  const count = tags.length
  const entrySelector = Math.floor(Math.log2(count))
  const searchRange = 2 ** entrySelector * 16
  const directory = writer()
  directory.u32(0x00010000)
  directory.u16(count)
  directory.u16(searchRange)
  directory.u16(entrySelector)
  directory.u16(count * 16 - searchRange)

  let offset = 12 + count * 16
  const bodies = []
  let headOffset = 0
  for (const tag of tags) {
    const data = tables[tag]
    directory.raw(Buffer.from(tag, 'latin1'))
    directory.u32(checksum(data))
    directory.u32(offset)
    directory.u32(data.length)
    if (tag === 'head') headOffset = offset
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)])
    bodies.push(padded)
    offset += padded.length
  }
  const font = Buffer.concat([directory.buffer(), ...bodies])
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, headOffset + 8)
  return font
}

for (const font of fonts) {
  const target = path.join(outputDirectory, font.file)
  writeFileSync(target, buildFont(font))
  console.log(`wrote ${path.relative(process.cwd(), target)}`)
}
