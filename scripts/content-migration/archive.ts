import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { exportIndexLimitBytes, exportTooLargeReason } from '@/modules/content-transfer/contracts'
import { assertObjectKey, sha256Bytes } from '@/modules/object-storage/provider'
import { ContentMigrationError } from './failure'
import {
  contentMigrationManifestSchema,
  describeMigrationField,
  type LoadedContentMigrationPackage,
  loadContentMigrationPackage,
  migrationAudioObjects,
} from './package'

// Audio is already compressed. A small JSON index followed by raw objects permits bounded-memory
// streaming and random access without extraction, external tar, or another archive dependency.
const MAGIC = Buffer.from('contexta-content-archive.v1\n')
const indexSchema = z.object({
  manifest: contentMigrationManifestSchema,
  objects: z.array(
    z.object({
      key: z.string(),
      size: z.number().int().positive(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    }),
  ),
})

export class ArchiveTooLargeError extends ContentMigrationError {}

async function readExactly(
  file: Awaited<ReturnType<typeof open>>,
  bytes: Buffer,
  position: number,
) {
  let offset = 0
  while (offset < bytes.length) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, position + offset)
    if (bytesRead === 0) throw new ContentMigrationError('Truncated archive index')
    offset += bytesRead
  }
}

export async function archiveSha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function writeContentMigrationArchive(directory: string, destination: string) {
  const pkg = await loadContentMigrationPackage(directory)
  const objects = new Map<string, { key: string; size: number; sha256: string }>()
  for (const object of migrationAudioObjects(pkg.manifest)) {
    assertObjectKey(object.key)
    const previous = objects.get(object.key)
    if (previous && JSON.stringify(previous) !== JSON.stringify(object))
      throw new ContentMigrationError('Conflicting archive object metadata')
    objects.set(object.key, object)
  }
  const index = Buffer.from(
    JSON.stringify({
      manifest: JSON.parse(new TextDecoder().decode(pkg.manifestBytes)),
      objects: [...objects.values()],
    }),
  )
  if (index.length > exportIndexLimitBytes) throw new ArchiveTooLargeError(exportTooLargeReason)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(index.length)
  const temporary = `${destination}.partial`
  const output = await open(temporary, 'w', 0o600)
  try {
    await output.writeFile(Buffer.concat([MAGIC, length, index]))
    for (const object of objects.values()) {
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of createReadStream(join(directory, 'objects', object.key))) {
        hash.update(chunk)
        size += chunk.length
        await output.writeFile(chunk)
      }
      if (size !== object.size || hash.digest('hex') !== object.sha256)
        throw new ContentMigrationError(`Archive object integrity failed: ${object.key}`)
    }
  } finally {
    await output.close()
  }
  await rename(temporary, destination)
  const sha256 = await archiveSha256(destination)
  await writeFile(`${destination}.sha256`, `${sha256}\n`, { mode: 0o600 })
  return { archive: destination, sha256 }
}

export async function loadContentMigrationArchive(
  path: string,
  expectedSha256?: string,
): Promise<LoadedContentMigrationPackage> {
  const expected = expectedSha256 ?? (await readFile(`${path}.sha256`, 'utf8')).trim()
  if (!/^[a-f0-9]{64}$/u.test(expected) || (await archiveSha256(path)) !== expected)
    throw new ContentMigrationError('Archive SHA-256 mismatch')
  return readContentMigrationArchive(path)
}

/** Inspect the archive structure and manifest before establishing an upload checksum. */
export async function readContentMigrationArchive(path: string): Promise<
  LoadedContentMigrationPackage & {
    objectRanges: ReadonlyMap<string, { offset: number; size: number; sha256: string }>
  }
> {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(MAGIC.length + 4)
    await readExactly(file, header, 0)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC))
      throw new ContentMigrationError('Unsupported content archive')
    const length = header.readUInt32BE(MAGIC.length)
    if (length > exportIndexLimitBytes)
      throw new ContentMigrationError('Archive index is too large')
    const bytes = Buffer.alloc(length)
    await readExactly(file, bytes, header.length)
    let raw: unknown
    try {
      raw = JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new ContentMigrationError('内容包索引损坏，无法读取清单。')
    }
    const parsed = indexSchema.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const manifest =
        raw && typeof raw === 'object' && 'manifest' in raw ? raw.manifest : undefined
      if (issue?.path[0] === 'manifest' && issue.path[1] === 'schemaVersion')
        throw new ContentMigrationError('此内容包的清单版本不受支持，请重新导出。')
      const location =
        issue?.path[0] === 'manifest'
          ? describeMigrationField(manifest, issue.path.slice(1))
          : issue?.path.join('.')
      throw new ContentMigrationError(`内容包清单字段不完整或无效：${location || 'manifest'}。`)
    }
    const index = parsed.data
    let offset = header.length + length
    const objects = new Map<string, { offset: number; size: number; sha256: string }>()
    for (const object of index.objects) {
      assertObjectKey(object.key)
      if (objects.has(object.key)) throw new ContentMigrationError('Duplicate archive object')
      objects.set(object.key, { offset, size: object.size, sha256: object.sha256 })
      offset += object.size
      if (!Number.isSafeInteger(offset)) throw new ContentMigrationError('Archive is too large')
    }
    if ((await stat(path)).size !== offset)
      throw new ContentMigrationError('Archive length mismatch')
    for (const entry of migrationAudioObjects(index.manifest)) {
      const object = objects.get(entry.key)
      if (!object || object.sha256 !== entry.sha256 || object.size !== entry.size) {
        const revision = index.manifest.revisions.findIndex((row) =>
          row.audio.some(({ asset }) => asset.objectKey === entry.key),
        )
        const pronunciation = index.manifest.pronunciations?.findIndex(
          ({ asset, packageObjectKey }) => (packageObjectKey ?? asset.objectKey) === entry.key,
        )
        const location = describeMigrationField(
          index.manifest,
          revision >= 0
            ? ['revisions', revision, 'audio']
            : ['pronunciations', pronunciation ?? -1, 'asset'],
        )
        throw new ContentMigrationError(`内容包缺少音频对象，或对象大小与清单不符：${location}。`)
      }
    }
    if (objects.size !== new Set(migrationAudioObjects(index.manifest).map(({ key }) => key)).size)
      throw new ContentMigrationError('内容包包含清单未引用的对象。')
    const manifestBytes = Buffer.from(JSON.stringify(index.manifest))
    return {
      objectRanges: objects,
      manifest: index.manifest,
      manifestBytes,
      manifestSha256: sha256Bytes(manifestBytes),
      async readObject(key) {
        const object = objects.get(key)
        if (!object) throw new ContentMigrationError('Object is not in archive')
        const chunks: Buffer[] = []
        for await (const chunk of createReadStream(path, {
          start: object.offset,
          end: object.offset + object.size - 1,
        }))
          chunks.push(chunk)
        const bytes = Buffer.concat(chunks)
        if (bytes.length !== object.size || sha256Bytes(bytes) !== object.sha256)
          throw new ContentMigrationError('Archive object SHA-256 mismatch')
        return bytes
      },
    }
  } finally {
    await file.close()
  }
}
