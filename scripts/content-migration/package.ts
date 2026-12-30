import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { getTableColumns, type InferInsertModel, type Table } from 'drizzle-orm'
import { z } from 'zod'
import { assertObjectKey, sha256Bytes } from '@/modules/object-storage/provider'
import { ContentMigrationError } from './failure'

/**
 * Internal export staging format (public CLI transports archive.ts): one directory holding `manifest.json` and the referenced audio
 * objects under `objects/<objectKey>`. Rows keep the Drizzle (camelCase) column names of the
 * source database so the importer can map them back onto the same tables.
 */
export const CONTENT_MIGRATION_SCHEMA_VERSION = 'content-migration-package.v5'
export const CONTENT_MIGRATION_MANIFEST = 'manifest.json'
const OBJECTS_DIRECTORY = 'objects'

const row = z.looseObject({ id: z.uuid() })
export type PackageRow = z.infer<typeof row>

const audioEntry = z.object({
  binding: z.looseObject({
    id: z.uuid(),
    slotKey: z.string().min(1),
    slotInstanceKey: z.string().min(1),
    sourceTextHash: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
  asset: z.looseObject({
    id: z.uuid(),
    objectKey: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    mimeType: z.enum(['audio/mpeg', 'audio/wav']),
    byteSize: z.number().int().positive(),
  }),
})

const pronunciationEntry = audioEntry.extend({
  packageObjectKey: z
    .string()
    .regex(/^word-pronunciations\/[0-9a-f-]+\/(american|british)-[a-f0-9]{64}\.(mp3|wav)$/u)
    .optional(),
  binding: z.looseObject({
    id: z.uuid(),
    wordId: z.uuid(),
    accent: z.enum(['american', 'british']),
    phonetic: z.string().trim().min(1).max(20_000).nullable().optional(),
    sourceTextHash: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
})

const revisionEntry = z.object({
  revision: z.looseObject({
    id: z.uuid(),
    wordId: z.uuid(),
    purposeId: z.uuid(),
    themeId: z.uuid(),
    themeScopeRevisionId: z.uuid(),
    revisionNumber: z.number().int().positive(),
    contentHash: z.string().nullable(),
  }),
  contentModules: z.array(row),
  senses: z.array(row),
  examples: z.array(z.looseObject({ id: z.uuid(), wordSenseId: z.uuid() })),
  generatedContent: z.looseObject({ wordRevisionId: z.uuid() }).nullable(),
  contexts: z.array(row),
  questions: z.array(z.looseObject({ id: z.uuid(), contextId: z.uuid().nullable() })),
  options: z.array(z.looseObject({ id: z.uuid(), questionRevisionId: z.uuid() })),
  audio: z.array(audioEntry),
  expectedAudio: z
    .array(
      z.object({
        slot: z.string().min(1),
        sourceTextHash: z.hash('sha256'),
      }),
    )
    .optional(),
  /**
   * Earlier source states of this content line, so the target can tell "only behind" from
   * "edited there". Absent in packages exported before fast-forward imports.
   */
  lineage: z
    .object({
      /** Source revisions of the line up to and including this one. */
      revisionIds: z.array(z.uuid()),
      /** Content hashes those revisions held before this one's current content. */
      contentHashes: z.array(z.string()),
    })
    .optional(),
})

const manifestV4Schema = z.object({
  schemaVersion: z.literal('content-migration-package.v4'),
  sourceEnvironment: z.string().min(1),
  exportedAt: z.iso.datetime(),
  contentThemes: z.array(
    z
      .looseObject({
        id: z.uuid(),
        normalizedName: z.string().min(1),
        sourceId: z.uuid().nullable().optional(),
      })
      .transform(({ sourceId: _sourceId, ...theme }) => theme),
  ),
  contentThemeScopeRevisions: z.array(
    z.looseObject({
      id: z.uuid(),
      themeId: z.uuid(),
      revisionNumber: z.number().int().positive(),
      scenes: z.array(z.string()).min(1),
    }),
  ),
  learningPurposes: z.array(
    z.looseObject({ id: z.uuid(), code: z.string().min(1), normalizedName: z.string().min(1) }),
  ),
  words: z.array(z.looseObject({ id: z.uuid(), normalizedLemma: z.string().min(1) })),
  wordbooks: z.array(
    z.looseObject({
      id: z.uuid(),
      code: z.string().min(1),
      purposeId: z.uuid(),
      themeId: z.uuid(),
    }),
  ),
  wordbookWords: z.array(
    z.looseObject({
      id: z.uuid(),
      wordbookId: z.uuid(),
      wordId: z.uuid(),
      position: z.number().int().positive(),
    }),
  ),
  revisions: z.array(revisionEntry),
  pronunciations: z.array(pronunciationEntry).optional(),
})

const manifestV5Schema = manifestV4Schema.extend({
  schemaVersion: z.literal(CONTENT_MIGRATION_SCHEMA_VERSION),
  pronunciations: z
    .array(
      pronunciationEntry
        .extend({
          binding: pronunciationEntry.shape.binding.required({ phonetic: true }),
        })
        .required({ packageObjectKey: true }),
    )
    .optional(),
})

const manifestV3Schema = manifestV4Schema.omit({ pronunciations: true }).extend({
  schemaVersion: z.literal('content-migration-package.v3'),
})

// Legacy source ownership is discarded at the reader boundary.
const manifestV2Schema = manifestV3Schema.extend({
  schemaVersion: z.literal('content-migration-package.v2'),
  contentSources: z.array(z.looseObject({ id: z.uuid(), name: z.string().min(1) })),
})

export const contentMigrationManifestSchema = z
  .discriminatedUnion('schemaVersion', [
    manifestV5Schema,
    manifestV4Schema,
    manifestV3Schema,
    manifestV2Schema,
  ])
  .transform(
    (
      manifest,
    ): Omit<z.infer<typeof manifestV4Schema>, 'schemaVersion'> & {
      schemaVersion: typeof CONTENT_MIGRATION_SCHEMA_VERSION
    } => {
      if (manifest.schemaVersion === CONTENT_MIGRATION_SCHEMA_VERSION) return manifest
      if (manifest.schemaVersion === 'content-migration-package.v4') {
        return {
          ...manifest,
          schemaVersion: CONTENT_MIGRATION_SCHEMA_VERSION,
          pronunciations: manifest.pronunciations?.map(
            ({ binding: { phonetic: _phonetic, ...binding }, asset }) => ({ binding, asset }),
          ),
        }
      }
      const { contentSources: _contentSources, ...content } = {
        contentSources: undefined,
        ...manifest,
      }
      return { ...content, schemaVersion: CONTENT_MIGRATION_SCHEMA_VERSION }
    },
  )

export type ContentMigrationManifest = z.infer<typeof contentMigrationManifestSchema>
export type ContentMigrationRevisionEntry = z.infer<typeof revisionEntry>
export type ContentMigrationAudioEntry = z.infer<typeof audioEntry>
export type ContentMigrationPronunciationEntry = z.infer<typeof pronunciationEntry>

export function migrationAudioObjects(manifest: ContentMigrationManifest) {
  return [
    ...manifest.revisions.flatMap(({ audio }) =>
      audio.map(({ asset }) => ({
        key: asset.objectKey,
        size: asset.byteSize,
        sha256: asset.sha256,
      })),
    ),
    ...(manifest.pronunciations ?? []).map(({ asset, packageObjectKey }) => ({
      key: packageObjectKey ?? asset.objectKey,
      size: asset.byteSize,
      sha256: asset.sha256,
    })),
  ]
}

export type LoadedContentMigrationPackage = {
  manifest: ContentMigrationManifest
  manifestBytes: Uint8Array
  manifestSha256: string
  readObject(objectKey: string): Promise<Uint8Array>
}

function objectPath(directory: string, objectKey: string): string {
  assertObjectKey(objectKey)
  const root = resolve(directory, OBJECTS_DIRECTORY)
  const target = resolve(root, objectKey)
  if (!target.startsWith(`${root}${sep}`))
    throw new ContentMigrationError(`迁移包对象路径无效：${objectKey}`)
  return target
}

export async function writeContentMigrationObject(
  directory: string,
  objectKey: string,
  bytes: Uint8Array,
): Promise<void> {
  const target = objectPath(directory, objectKey)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, bytes)
}

export async function writeContentMigrationManifest(
  directory: string,
  manifest: ContentMigrationManifest,
): Promise<void> {
  await writeFile(join(directory, CONTENT_MIGRATION_MANIFEST), `${JSON.stringify(manifest)}\n`)
}

export async function loadContentMigrationPackage(
  directory: string,
): Promise<LoadedContentMigrationPackage> {
  const manifestBytes = new Uint8Array(await readFile(join(directory, CONTENT_MIGRATION_MANIFEST)))
  const parsed = contentMigrationManifestSchema.safeParse(
    JSON.parse(new TextDecoder().decode(manifestBytes)),
  )
  if (!parsed.success) {
    throw parsed.error
  }
  return {
    manifest: parsed.data,
    manifestBytes,
    manifestSha256: sha256Bytes(manifestBytes),
    async readObject(objectKey) {
      return new Uint8Array(await readFile(objectPath(directory, objectKey)))
    },
  }
}

/**
 * Turns an exported row back into insert values for `table`: unknown keys are dropped and
 * timestamp columns, serialized as ISO strings, become Dates again.
 */
export function toInsertValues<TTable extends Table>(
  table: TTable,
  source: Record<string, unknown>,
  overrides: Partial<InferInsertModel<TTable>> = {},
): InferInsertModel<TTable> {
  const values: Record<string, unknown> = {}
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (!(key in source)) continue
    const value = source[key]
    values[key] = column.dataType === 'date' && typeof value === 'string' ? new Date(value) : value
  }
  return { ...values, ...overrides } as InferInsertModel<TTable>
}

/** A manifest error can still identify the source book and word before schema validation. */
export function describeMigrationField(manifest: unknown, path: PropertyKey[]) {
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const rows = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.map(object) : []
  const source = object(manifest)
  const [table, index] = path
  const entry =
    typeof table === 'string' && typeof index === 'number' ? rows(source[table])[index] : undefined
  const revision = object(entry?.revision)
  const wordId =
    revision.wordId ??
    object(entry?.binding).wordId ??
    entry?.wordId ??
    (table === 'words' ? entry?.id : undefined)
  const bookIds = new Set(
    rows(source.wordbookWords)
      .filter((member) => wordId && member.wordId === wordId)
      .map((member) => member.wordbookId),
  )
  const bookNames = rows(source.wordbooks)
    .filter(
      (book) =>
        (table === 'wordbooks' && entry?.id === book.id) ||
        entry?.wordbookId === book.id ||
        (bookIds.has(book.id) &&
          (!revision.purposeId ||
            (book.purposeId === revision.purposeId && book.themeId === revision.themeId))),
    )
    .map((book) => book.name ?? book.code)
    .filter((name): name is string => typeof name === 'string')
  const word = rows(source.words).find((word) => wordId && word.id === wordId)?.normalizedLemma
  return [...bookNames, typeof word === 'string' ? word : '', path.map(String).join('.')]
    .filter(Boolean)
    .join(' / ')
}
