import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { sha256Bytes } from '@/modules/object-storage/provider'
import {
  archiveSha256,
  loadContentMigrationArchive,
  writeContentMigrationArchive,
} from '../scripts/content-migration/archive'
import {
  CONTENT_MIGRATION_SCHEMA_VERSION,
  type ContentMigrationManifest,
  writeContentMigrationManifest,
  writeContentMigrationObject,
} from '../scripts/content-migration/package'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'content-archive-test-'))
  directories.push(directory)
  const bytes = Buffer.from('test audio')
  const key = 'audio/test.mp3'
  const manifest: ContentMigrationManifest = {
    schemaVersion: CONTENT_MIGRATION_SCHEMA_VERSION,
    sourceEnvironment: 'local',
    exportedAt: new Date().toISOString(),
    contentThemes: [],
    contentThemeScopeRevisions: [],
    learningPurposes: [],
    words: [],
    wordbooks: [],
    wordbookWords: [],
    revisions: [
      {
        revision: {
          id: randomUUID(),
          wordId: randomUUID(),
          purposeId: randomUUID(),
          themeId: randomUUID(),
          themeScopeRevisionId: randomUUID(),
          revisionNumber: 1,
          contentHash: null,
        },
        contentModules: [],
        senses: [],
        examples: [],
        generatedContent: null,
        contexts: [],
        questions: [],
        options: [],
        audio: [
          {
            binding: {
              id: randomUUID(),
              slotKey: 'word.pronunciation.us',
              slotInstanceKey: 'word.pronunciation.us',
              sourceTextHash: 'a'.repeat(64),
            },
            asset: {
              id: randomUUID(),
              objectKey: key,
              sha256: sha256Bytes(bytes),
              byteSize: bytes.length,
              mimeType: 'audio/mpeg',
            },
          },
        ],
      },
    ],
  }
  await writeContentMigrationManifest(directory, manifest)
  await writeContentMigrationObject(directory, key, bytes)
  const path = join(directory, 'package.ctxa')
  await writeContentMigrationArchive(directory, path)
  return { path, bytes, key, manifest }
}
it('round trips manifest and binary objects, with a SHA-256 sidecar', async () => {
  const { path, bytes, key, manifest } = await fixture()
  const loaded = await loadContentMigrationArchive(path)
  expect(loaded.manifest).toEqual(manifest)
  expect(await loaded.readObject(key)).toEqual(bytes)
  expect((await readFile(`${path}.sha256`, 'utf8')).trim()).toBe(await archiveSha256(path))
  await expect(loaded.readObject('../secret')).rejects.toThrow('not in archive')
})
it.each([randomUUID(), null, undefined])(
  'reads a legacy v2 archive with theme sourceId=%s as v4',
  async (sourceId) => {
    const { path, bytes, key, manifest } = await fixture()
    const theme = { id: randomUUID(), name: 'Legacy theme', normalizedName: 'legacy theme' }
    // Build the old wire format directly: the current archive writer always emits v4.
    const index = Buffer.from(
      JSON.stringify({
        manifest: {
          ...manifest,
          schemaVersion: 'content-migration-package.v2',
          contentSources: [{ id: sourceId ?? randomUUID(), name: 'Legacy source' }],
          contentThemes: [{ ...theme, sourceId }],
        },
        objects: [{ key, size: bytes.length, sha256: sha256Bytes(bytes) }],
      }),
    )
    const length = Buffer.alloc(4)
    length.writeUInt32BE(index.length)
    await writeFile(
      path,
      Buffer.concat([Buffer.from('contexta-content-archive.v1\n'), length, index, bytes]),
    )
    await writeFile(`${path}.sha256`, await archiveSha256(path))
    const loaded = await loadContentMigrationArchive(path)
    expect(loaded.manifest).toEqual({ ...manifest, contentThemes: [theme] })
    expect(await loaded.readObject(key)).toEqual(bytes)
  },
)
it('rejects corruption and truncation before import', async () => {
  const { path } = await fixture()
  const original = await readFile(path)
  await writeFile(path, original.subarray(0, original.length - 1))
  await expect(loadContentMigrationArchive(path)).rejects.toThrow('SHA-256 mismatch')
  await writeFile(`${path}.sha256`, await archiveSha256(path))
  await expect(loadContentMigrationArchive(path)).rejects.toThrow('length mismatch')
})
it('rejects corrupt object bytes even if the archive checksum is replaced', async () => {
  const { path, key } = await fixture()
  const corrupt = await readFile(path)
  corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 0xff
  await writeFile(path, corrupt)
  await writeFile(`${path}.sha256`, await archiveSha256(path))
  const loaded = await loadContentMigrationArchive(path)
  await expect(loaded.readObject(key)).rejects.toThrow('object SHA-256 mismatch')
})
it('rejects path traversal in an archive index', async () => {
  const { path } = await fixture()
  const bytes = await readFile(path)
  // Same byte length keeps the index and framing valid, isolating path validation.
  await writeFile(
    path,
    Buffer.from(bytes.toString('utf8').replaceAll('audio/test.mp3', '../xx/test.mp3')),
  )
  await writeFile(`${path}.sha256`, await archiveSha256(path))
  await expect(loadContentMigrationArchive(path)).rejects.toThrow()
})
