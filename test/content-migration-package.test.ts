import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { learningPurposes } from '@/db/schema'
import { sha256Bytes } from '@/modules/object-storage/provider'
import {
  contentMigrationManifestSchema,
  loadContentMigrationPackage,
  toInsertValues,
} from '../scripts/content-migration/package'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

function manifest() {
  return {
    schemaVersion: 'content-migration-package.v5',
    sourceEnvironment: 'local',
    exportedAt: new Date().toISOString(),
    contentThemes: [{ id: randomUUID(), name: 'Theme', normalizedName: 'theme' }],
    contentThemeScopeRevisions: [],
    learningPurposes: [],
    words: [],
    wordbooks: [],
    wordbookWords: [],
    revisions: [],
  }
}

it('accepts a source-free v5 manifest and rejects unsupported schema versions', () => {
  const input = manifest()
  expect(contentMigrationManifestSchema.parse(input)).toEqual(input)
  expect(contentMigrationManifestSchema.safeParse({ ...input, schemaVersion: 'v5' }).success).toBe(
    false,
  )
})

it('accepts a v4 pronunciation without an explicit phonetic or archive path', () => {
  const binding = {
    id: randomUUID(),
    wordId: randomUUID(),
    accent: 'american',
    sourceTextHash: 'a'.repeat(64),
  }
  const asset = {
    id: randomUUID(),
    objectKey: 'tts/old.mp3',
    sha256: 'b'.repeat(64),
    mimeType: 'audio/mpeg',
    byteSize: 100,
  }
  const legacy = {
    ...manifest(),
    schemaVersion: 'content-migration-package.v4',
    pronunciations: [{ binding, asset }],
  }
  expect(contentMigrationManifestSchema.parse(legacy).pronunciations).toEqual([{ binding, asset }])
  expect(
    contentMigrationManifestSchema.safeParse({
      ...legacy,
      schemaVersion: 'content-migration-package.v5',
    }).success,
  ).toBe(false)
})

it.each([randomUUID(), null, undefined])(
  'normalises v2 theme sourceId=%s at the directory reader',
  async (sourceId) => {
    const directory = await mkdtemp(join(tmpdir(), 'migration-package-'))
    directories.push(directory)
    const expected = manifest()
    const legacy = {
      ...expected,
      schemaVersion: 'content-migration-package.v2',
      contentSources: [{ id: sourceId ?? randomUUID(), name: 'Legacy source' }],
      contentThemes: expected.contentThemes.map((theme) => ({ ...theme, sourceId })),
    }
    const bytes = Buffer.from(JSON.stringify(legacy))
    await writeFile(join(directory, 'manifest.json'), bytes)
    expect(contentMigrationManifestSchema.parse(legacy)).toEqual(expected)
    const loaded = await loadContentMigrationPackage(directory)
    expect(loaded.manifest).toEqual(expected)
    expect(loaded.manifestBytes).toEqual(new Uint8Array(bytes))
    expect(loaded.manifestSha256).toBe(sha256Bytes(bytes))
  },
)

it('restores learning purpose dates and leaves absent legacy dates to column defaults', () => {
  const dates = {
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    archivedAt: '2026-03-01T00:00:00.000Z',
  }
  const purpose = { id: randomUUID(), code: 'test', name: 'Test', normalizedName: 'test' }
  const parsed = contentMigrationManifestSchema.parse({
    ...manifest(),
    learningPurposes: [{ ...purpose, ...dates }],
  })
  expect(toInsertValues(learningPurposes, parsed.learningPurposes[0] ?? {})).toEqual({
    ...purpose,
    ...Object.fromEntries(Object.entries(dates).map(([key, value]) => [key, new Date(value)])),
  })
  expect(toInsertValues(learningPurposes, purpose)).toEqual(purpose)
  expect(toInsertValues(learningPurposes, { ...purpose, archivedAt: null }).archivedAt).toBeNull()
})
