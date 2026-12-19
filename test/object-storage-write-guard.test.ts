import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CapacityGuardedObjectStorageProvider,
  FakeObjectStorageProvider,
  ObjectStorageError,
} from '@/modules/object-storage'

const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function stateFile(writesAllowed: boolean, checkedAt = '2026-09-16T01:00:00.000Z') {
  const root = await mkdtemp(join(tmpdir(), 'contexta-storage-guard-'))
  roots.push(root)
  const path = join(root, 'status.json')
  await writeFile(
    path,
    JSON.stringify({
      schemaVersion: 'object-storage-capacity.v1',
      checkedAt,
      writesAllowed,
      retryWhen: '磁盘清理并由探针确认后重试',
      singleFailureDomain: true,
      disk: { usedPercent: writesAllowed ? 60 : 81, warningPercent: 70, blockPercent: 80 },
      media: {
        bytes: 0,
        evaluateAtBytes: 15 * 1024 ** 3,
        hardPlanningAtBytes: 20 * 1024 ** 3,
      },
      monthlyEgress: {
        month: '2026-09',
        bytes: 0,
        warningAtBytes: 300 * 1024 ** 3,
        migrationAtBytes: 400 * 1024 ** 3,
        measurementIncomplete: false,
      },
      alerts: writesAllowed ? [] : ['disk_warning', 'disk_write_block'],
    }),
  )
  return path
}

describe('object-storage write capacity guard', () => {
  it('blocks writes and upload signatures while preserving reads and controlled deletes', async () => {
    const now = new Date('2026-09-16T01:05:00.000Z')
    const delegate = new FakeObjectStorageProvider()
    const bytes = new TextEncoder().encode('existing object')
    const stored = await delegate.putImmutable({
      bucketRole: 'transfer',
      objectKey: 'tts/existing.zip',
      bytes,
      mimeType: 'application/zip',
    })
    const guarded = new CapacityGuardedObjectStorageProvider(
      delegate,
      await stateFile(false),
      () => now,
    )

    await expect(
      guarded.putImmutable({
        bucketRole: 'transfer',
        objectKey: 'tts/new.zip',
        bytes,
        mimeType: 'application/zip',
      }),
    ).rejects.toMatchObject({ category: 'unavailable', retryable: true })
    await expect(
      guarded.presignPut({
        bucketRole: 'transfer',
        objectKey: 'tts/new.zip',
        mimeType: 'application/zip',
        sha256: stored.sha256,
      }),
    ).rejects.toBeInstanceOf(ObjectStorageError)
    await expect(
      guarded.getObject({
        bucketRole: 'transfer',
        objectKey: stored.objectKey,
        expectedSha256: stored.sha256,
      }),
    ).resolves.toMatchObject({ mimeType: 'application/zip' })
    await expect(
      guarded.deleteIfMatch({
        bucketRole: 'transfer',
        objectKey: stored.objectKey,
        expectedSha256: stored.sha256,
      }),
    ).resolves.toBeUndefined()
  })

  it('fails closed when the state is stale or malformed', async () => {
    const path = await stateFile(true, '2026-09-16T00:00:00.000Z')
    const guarded = new CapacityGuardedObjectStorageProvider(
      new FakeObjectStorageProvider(),
      path,
      () => new Date('2026-09-16T01:00:00.000Z'),
    )
    await expect(guarded.assertWritable()).rejects.toMatchObject({ retryable: true })
    await writeFile(path, '{broken')
    await expect(guarded.assertWritable()).rejects.toMatchObject({ retryable: true })
  })

  it('allows writes only after a fresh probe has reopened the gate', async () => {
    const path = await stateFile(true)
    const guarded = new CapacityGuardedObjectStorageProvider(
      new FakeObjectStorageProvider(),
      path,
      () => new Date('2026-09-16T01:05:00.000Z'),
    )
    await expect(guarded.assertWritable()).resolves.toBeUndefined()
    expect(JSON.parse(await readFile(path, 'utf8')).writesAllowed).toBe(true)
  })
})
