import { createHmac, timingSafeEqual } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import { z } from 'zod'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import {
  type TtsContentSlotKey,
  ttsAccentRequirementSchema,
  ttsContentSlotKeySchema,
} from '@/modules/content/generation/tts-capabilities'
import { readingKey } from './reading-key'

export const ttsExportPackageSchemaVersion = 'tts-export-package.v4' as const
export const ttsWordExportPackageSchemaVersion = 'tts-export-package.v3' as const
export const legacyTtsExportPackageSchemaVersion = 'tts-export-package.v2' as const
export type TtsExportManifestVersion =
  | typeof ttsExportPackageSchemaVersion
  | typeof ttsWordExportPackageSchemaVersion
  | typeof legacyTtsExportPackageSchemaVersion
export const TTS_SYNC_EXPORT_MAX_REVISIONS = 100
export const TTS_BULK_EXPORT_MAX_REVISIONS = 10_000
export const TTS_EXPORT_MANIFEST_MAX_ITEMS = 100_000
export const TTS_EXPORT_MANIFEST_MAX_BYTES = 16 * 1_024 * 1_024

export const ttsBulkExportScopeSchema = z.strictObject({
  kind: z.literal('word_filter'),
  query: z.string().trim().max(120).optional(),
  purposeId: z.uuid().optional(),
  themeId: z.uuid().optional(),
  archived: z.enum(['active', 'archived', 'all']).default('active'),
})

export type TtsBulkExportScope = z.infer<typeof ttsBulkExportScopeSchema>

/** Historical jobs may still carry the retired source filter; it no longer scopes content. */
export const ttsBulkExportScopeSnapshotSchema = z.preprocess((value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sourceId'))
}, ttsBulkExportScopeSchema)

/** Where an audio slot's file sits inside a package: one folder per word, then per content version. */
export const ttsExportAudioFilePattern =
  /^audio\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:pron\/(?:us|uk)(?:-[a-f0-9]{64})?|v[1-9][0-9]*(?:-[1-9][0-9]*)?\/(?:pron\/(?:us|uk)|reading\/reading-[1-9][0-9]*|questions\/question-[1-9][0-9]*))\.mp3$/u

const manifestItemSchema = z.strictObject({
  itemId: z.uuid(),
  contentType: ttsContentSlotKeySchema,
  slotInstanceKey: z.string().trim().min(1).max(240),
  language: z.literal('en'),
  accent: ttsAccentRequirementSchema,
  contentRef: z.string().min(1).max(200).nullable(),
  sourceTextHash: z.string().regex(/^[a-f0-9]{64}$/u),
  text: z
    .string()
    .min(1)
    .max(20_000)
    .refine((value) => value.trim().length > 0, 'text 不能为空'),
  audioFile: z.string().regex(ttsExportAudioFilePattern),
})

const manifestEntrySchema = z.strictObject({
  revisionId: z.uuid(),
  word: z
    .string()
    .min(1)
    .max(240)
    .refine((value) => value.trim().length > 0, 'word 不能为空'),
  revisionNumber: z.number().int().positive(),
  directory: z.string().regex(/^audio\/[a-z0-9]+(?:-[a-z0-9]+)*\/v[1-9][0-9]*(?:-[1-9][0-9]*)?$/u),
  items: z.array(manifestItemSchema).min(1),
})

const wordEntrySchema = manifestEntrySchema.pick({ word: true }).extend({
  wordId: z.uuid(),
  directory: z.string().regex(/^audio\/[a-z0-9]+(?:-[a-z0-9]+)*\/pron$/u),
  items: z.array(manifestItemSchema).min(1),
})

const phoneticSchema = z.string().trim().min(1).max(20_000).nullable()
const readingEntrySchema = wordEntrySchema.extend({
  items: z.array(manifestItemSchema.extend({ phonetic: phoneticSchema })).min(1),
})

export const ttsExportManifestSchema = z.discriminatedUnion('schemaVersion', [
  z.strictObject({
    schemaVersion: z.literal(legacyTtsExportPackageSchemaVersion),
    entries: z.array(manifestEntrySchema).min(1),
  }),
  z.strictObject({
    schemaVersion: z.literal(ttsWordExportPackageSchemaVersion),
    entries: z.array(z.union([wordEntrySchema, manifestEntrySchema])).min(1),
  }),
  z.strictObject({
    schemaVersion: z.literal(ttsExportPackageSchemaVersion),
    entries: z.array(z.union([readingEntrySchema, manifestEntrySchema])).min(1),
  }),
])

const revisionRowSchema = manifestItemSchema.extend({
  revisionId: manifestEntrySchema.shape.revisionId,
  word: manifestEntrySchema.shape.word,
  revisionNumber: manifestEntrySchema.shape.revisionNumber,
})

const pronunciationRowSchema = manifestItemSchema.extend({
  wordId: z.uuid(),
  word: manifestEntrySchema.shape.word,
  phonetic: phoneticSchema.optional(),
})

export const ttsExportManifestRowSchema = z.union([revisionRowSchema, pronunciationRowSchema])
export type TtsExportManifestRow = z.infer<typeof ttsExportManifestRowSchema>

function wordDirectoryName(word: string): string {
  const name = word
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return name || 'word'
}

/**
 * Assigns each audio slot its file inside the package. Folder names are decided here once, so the
 * external generator writes to the manifest's paths and never derives them.
 */
export function assignTtsExportAudioFiles<
  Slot extends {
    revisionId: string
    word: string
    wordLevel?: boolean
    phonetic?: string | null
    revisionNumber: number
    contentType: TtsContentSlotKey
  },
>(slots: readonly Slot[]): Array<Slot & { audioFile: string }> {
  const directoryByWord = new Map<string, string>()
  const taken = new Set<string>()
  const questionCountByRevision = new Map<string, number>()
  const rootByRevision = new Map<string, string>()
  const takenRoots = new Set<string>()
  return slots.map((slot) => {
    let directory = directoryByWord.get(slot.word)
    if (!directory) {
      const base = wordDirectoryName(slot.word)
      directory = base
      // Different words can reduce to the same folder name.
      for (let suffix = 2; taken.has(directory); suffix += 1) directory = `${base}-${suffix}`
      taken.add(directory)
      directoryByWord.set(slot.word, directory)
    }
    if (slot.wordLevel) {
      const key = readingKey(slot.phonetic)
      const suffix = key ? `-${stableGenerationHash(key)}` : ''
      return {
        ...slot,
        audioFile: `audio/${directory}/pron/${slot.contentType.endsWith('.us') ? 'us' : 'uk'}${suffix}.mp3`,
      }
    }
    let root = rootByRevision.get(slot.revisionId)
    if (!root) {
      // Numbers restart per purpose and theme, so one word can export two "v1" revisions.
      const base = `audio/${directory}/v${slot.revisionNumber}`
      root = base
      for (let suffix = 2; takenRoots.has(root); suffix += 1) root = `${base}-${suffix}`
      takenRoots.add(root)
      rootByRevision.set(slot.revisionId, root)
    }
    if (
      slot.contentType === 'word.pronunciation.us' ||
      slot.contentType === 'word.pronunciation.uk'
    ) {
      return {
        ...slot,
        audioFile: `${root}/pron/${slot.contentType.endsWith('.us') ? 'us' : 'uk'}.mp3`,
      }
    }
    // A content version has a single card reading; the number is kept for later readings.
    if (slot.contentType === 'card.reading') {
      return { ...slot, audioFile: `${root}/reading/reading-1.mp3` }
    }
    const question = (questionCountByRevision.get(slot.revisionId) ?? 0) + 1
    questionCountByRevision.set(slot.revisionId, question)
    return { ...slot, audioFile: `${root}/questions/question-${question}.mp3` }
  })
}

function packageSigningKey(secret: string): Buffer {
  if (secret.length < 32) throw new Error('TTS package signing secret is unavailable')
  return createHmac('sha256', secret).update('contexta:tts-export-package:v2').digest()
}

export function signTtsExportManifest(manifestBytes: Uint8Array, secret: string): string {
  return createHmac('sha256', packageSigningKey(secret)).update(manifestBytes).digest('hex')
}

export function verifyTtsExportManifestSignature(
  manifestBytes: Uint8Array,
  signature: string,
  secret: string,
): boolean {
  if (!/^[a-f0-9]{64}$/u.test(signature)) return false
  const expected = Buffer.from(signTtsExportManifest(manifestBytes, secret), 'hex')
  const actual = Buffer.from(signature, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function buildTtsExportManifestJson(
  rows: readonly TtsExportManifestRow[],
  version: TtsExportManifestVersion = rows.some((row) => 'phonetic' in row)
    ? ttsExportPackageSchemaVersion
    : rows.some((row) => 'wordId' in row)
      ? ttsWordExportPackageSchemaVersion
      : legacyTtsExportPackageSchemaVersion,
): string {
  const entries = new Map<
    string,
    | z.infer<typeof manifestEntrySchema>
    | (Omit<z.infer<typeof wordEntrySchema>, 'items'> & {
        items: Array<z.infer<typeof manifestItemSchema> & { phonetic?: string | null }>
      })
  >()
  for (const row of rows) {
    const parsed = ttsExportManifestRowSchema.parse(row)
    const directory = parsed.audioFile.split('/').slice(0, 3).join('/')
    const { word, ...data } = parsed
    if ('wordId' in data) {
      const { wordId, ...item } = data
      const entry = entries.get(wordId) ?? { wordId, word, directory, items: [] }
      entry.items.push(item)
      entries.set(wordId, entry)
    } else {
      const { revisionId, revisionNumber, ...item } = data
      const entry = entries.get(revisionId) ?? {
        revisionId,
        word,
        revisionNumber,
        directory,
        items: [],
      }
      entry.items.push(item)
      entries.set(revisionId, entry)
    }
  }
  const manifest = ttsExportManifestSchema.parse({
    schemaVersion: version,
    entries: [...entries.values()],
  })
  return `${JSON.stringify(manifest, null, 2)}\n`
}

export function parseTtsExportManifestJson(json: string): TtsExportManifestRow[] {
  const manifest = ttsExportManifestSchema.parse(JSON.parse(json))
  return manifest.entries.flatMap(({ items, directory, ...entry }) =>
    items.map((item) => {
      const pronunciation =
        item.contentType === 'word.pronunciation.us' || item.contentType === 'word.pronunciation.uk'
      if (
        !item.audioFile.startsWith(`${directory}/`) ||
        (manifest.schemaVersion !== legacyTtsExportPackageSchemaVersion &&
          pronunciation !== 'wordId' in entry)
      ) {
        throw new Error('TTS export manifest item lies outside its target directory')
      }
      return { ...item, ...entry }
    }),
  )
}

const fixedZipTimestamp = new Date('2000-01-01T00:00:00.000Z')

export class TtsExportManifestLimitError extends Error {}

export function buildTtsExportZip(
  rows: readonly TtsExportManifestRow[],
  secret: string,
  version?: TtsExportManifestVersion,
): Uint8Array {
  const manifest = buildTtsExportManifestJson(rows, version)
  const manifestBytes = strToU8(manifest)
  if (manifestBytes.byteLength > TTS_EXPORT_MANIFEST_MAX_BYTES) {
    throw new TtsExportManifestLimitError('待配音文本的清单超过大小上限')
  }
  return zipSync(
    {
      'manifest.json': [manifestBytes, { level: 0, mtime: fixedZipTimestamp }],
      'manifest.sig': [
        strToU8(`${signTtsExportManifest(manifestBytes, secret)}\n`),
        { level: 0, mtime: fixedZipTimestamp },
      ],
      'audio/': [new Uint8Array(), { level: 0, mtime: fixedZipTimestamp }],
    },
    { level: 0 },
  )
}
