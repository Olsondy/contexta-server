import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeObjectStorageProvider, resetFakeObjectStorage } from '@/modules/object-storage'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for storage maintenance integration tests`)
  return value
}

const url = new URL('postgres://localhost')
url.username = required('CONTEXTA_APP_ROLE')
url.password = required('CONTEXTA_APP_PASSWORD')
url.hostname = required('CONTEXTA_DATABASE_HOST')
url.port = required('CONTEXTA_DATABASE_PORT')
url.pathname = required('CONTEXTA_DATABASE_NAME')
url.searchParams.set('search_path', process.env.CONTEXTA_TEST_SCHEMA ?? 'public')
process.env.DATABASE_URL = url.toString()
process.env.BETTER_AUTH_SECRET ??= 'storage-maintenance-integration-secret'

const sql = postgres(url.toString(), { max: 1, prepare: false })
const ids = {
  exportJob: randomUUID(),
  abandonedImport: randomUUID(),
  retainedImport: randomUUID(),
  retainedImportItem: randomUUID(),
  orphanAsset: randomUUID(),
  referencedAsset: randomUUID(),
  word: randomUUID(),
  rebuiltAsset: randomUUID(),
}
const storage = new FakeObjectStorageProvider()
let adminId = ''
let databaseClient: typeof import('@/db/client').sql
let runStorageCleanup: typeof import('../scripts/storage/maintenance').runStorageCleanup

beforeAll(async () => {
  const [admin] = await sql<Array<{ id: string }>>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('Storage maintenance integration tests require an administrator')
  adminId = admin.id
  const old = new Date('2025-01-01T00:00:00.000Z')
  const transferBytes = new TextEncoder().encode('retained transfer package')
  const orphanBytes = new TextEncoder().encode('unreferenced media')
  const referencedBytes = new TextEncoder().encode('historically referenced media')
  const exportObject = await storage.putImmutable({
    bucketRole: 'transfer',
    objectKey: `tts/bulk-exports/${ids.exportJob}.zip`,
    bytes: transferBytes,
    mimeType: 'application/zip',
  })
  const abandonedObject = await storage.putImmutable({
    bucketRole: 'transfer',
    objectKey: `tts/imports/${ids.abandonedImport}.zip`,
    bytes: transferBytes,
    mimeType: 'application/zip',
  })
  const orphanObject = await storage.putImmutable({
    bucketRole: 'media',
    objectKey: `tts/import/${ids.orphanAsset}.mp3`,
    bytes: orphanBytes,
    mimeType: 'audio/mpeg',
  })
  const referencedObject = await storage.putImmutable({
    bucketRole: 'media',
    objectKey: `tts/import/${ids.referencedAsset}.mp3`,
    bytes: referencedBytes,
    mimeType: 'audio/mpeg',
  })
  await sql`
    insert into tts_bulk_export_jobs (
      id, status, scope_snapshot, revision_count, item_count,
      requested_by_admin_user_id, storage_backend, bucket_role, object_key,
      sha256, mime_type, byte_size, completed_at, created_at, updated_at
    ) values (
      ${ids.exportJob}, 'succeeded', ${sql.json({ kind: 'word_filter', archived: 'active' })}, 1, 1,
      ${adminId}, 'fake', 'transfer', ${exportObject.objectKey}, ${exportObject.sha256},
      'application/zip', ${exportObject.byteSize}, ${old}, ${old}, ${old}
    )
  `
  await sql`
    insert into tts_import_jobs (
      id, status, storage_backend, bucket_role, object_key, sha256, mime_type,
      byte_size, requested_by_admin_user_id, available_at, created_at, updated_at
    ) values
    (
      ${ids.abandonedImport}, 'pending', 'fake', 'transfer', ${abandonedObject.objectKey},
      ${abandonedObject.sha256}, 'application/zip', ${abandonedObject.byteSize}, ${adminId},
      '9999-12-31T23:59:59Z', ${old}, ${old}
    ),
    (
      ${ids.retainedImport}, 'succeeded', 'fake', 'transfer',
      ${`tts/imports/${ids.retainedImport}.zip`}, ${'b'.repeat(64)}, 'application/zip', 1,
      ${adminId}, ${old}, ${old}, ${old}
    )
  `
  await sql`
    insert into audio_assets (
      id, storage_backend, bucket_role, object_key, sha256, mime_type, byte_size,
      duration_ms, source_type, source_ref_id, created_at
    ) values
    (
      ${ids.orphanAsset}, 'fake', 'media', ${orphanObject.objectKey}, ${orphanObject.sha256},
      'audio/mpeg', ${orphanObject.byteSize}, 100, 'external_import', ${randomUUID()}, ${old}
    ),
    (
      ${ids.referencedAsset}, 'fake', 'media', ${referencedObject.objectKey},
      ${referencedObject.sha256}, 'audio/mpeg', ${referencedObject.byteSize}, 100,
      'external_import', ${randomUUID()}, ${old}
    )
  `
  await sql`
    insert into tts_import_items (
      id, tts_import_job_id, manifest_item_id, slot_instance_key, source_text_hash,
      status, outcome, result_code, audio_asset_id, completed_at, created_at
    ) values (
      ${ids.retainedImportItem}, ${ids.retainedImport}, ${randomUUID()}, 'card.reading',
      ${'c'.repeat(64)}, 'succeeded', 'succeeded', 'IMPORTED', null, ${old}, ${old}
    )
  `
  await sql`insert into words (id, lemma, normalized_lemma, created_by_admin_user_id)
    values (${ids.word}, 'pronunciation only', 'pronunciation only', ${adminId})`
  await sql`insert into word_pronunciation_bindings
    (word_id, accent, source_text_hash, audio_asset_id, bound_by_tts_import_item_id)
    values (${ids.word}, 'american', ${'c'.repeat(64)}, ${ids.referencedAsset}, ${ids.retainedImportItem})`
  ;({ runStorageCleanup } = await import('../scripts/storage/maintenance'))
  ;({ sql: databaseClient } = await import('@/db/client'))
})

afterAll(async () => {
  await sql`delete from word_pronunciation_bindings where word_id=${ids.word}`
  await sql`delete from words where id=${ids.word}`
  await sql`delete from tts_import_items where id = ${ids.retainedImportItem}`
  await sql`delete from tts_import_jobs where id in (${ids.abandonedImport}, ${ids.retainedImport})`
  await sql`delete from tts_bulk_export_jobs where id = ${ids.exportJob}`
  await sql`delete from audio_assets where id in (${ids.orphanAsset}, ${ids.referencedAsset}, ${ids.rebuiltAsset})`
  resetFakeObjectStorage()
  await Promise.all([sql.end(), databaseClient?.end()])
})

describe('TTS storage retention', () => {
  it('purges retained transfer objects and only unreferenced permanent media', async () => {
    const result = await runStorageCleanup({
      storage,
      now: new Date('2026-09-16T00:00:00.000Z'),
    })
    expect(result).toMatchObject({ transferPurged: 3, mediaDeleted: 1 })
    const [abandoned] = await sql<Array<{ status: string; purged: boolean }>>`
      select status, object_purged_at is not null as purged
      from tts_import_jobs where id = ${ids.abandonedImport}
    `
    expect(abandoned).toEqual({ status: 'cancelled', purged: true })
    const assetRows = await sql<Array<{ id: string; deleted: boolean }>>`
      select id, object_deleted_at is not null as deleted
      from audio_assets where id in (${ids.orphanAsset}, ${ids.referencedAsset}) order by id
    `
    const byId = new Map(assetRows.map((row) => [row.id, row.deleted]))
    expect(byId.get(ids.orphanAsset)).toBe(true)
    expect(byId.get(ids.referencedAsset)).toBe(false)
    await expect(
      storage.getObject({ bucketRole: 'media', objectKey: `tts/import/${ids.orphanAsset}.mp3` }),
    ).rejects.toMatchObject({ category: 'not_found' })
    await expect(
      storage.getObject({
        bucketRole: 'media',
        objectKey: `tts/import/${ids.referencedAsset}.mp3`,
      }),
    ).resolves.toBeDefined()
    await storage.putImmutable({
      bucketRole: 'media',
      objectKey: `tts/import/${ids.orphanAsset}.mp3`,
      bytes: new TextEncoder().encode('unreferenced media'),
      mimeType: 'audio/mpeg',
    })
    const [rebuilt] = await sql<Array<{ id: string }>>`
      insert into audio_assets (
        id, storage_backend, bucket_role, object_key, sha256, mime_type, byte_size,
        duration_ms, source_type, source_ref_id, created_at
      ) select
        ${ids.rebuiltAsset}, storage_backend, bucket_role, object_key, sha256, mime_type,
        byte_size, duration_ms, source_type, ${randomUUID()}, now()
      from audio_assets where id = ${ids.orphanAsset}
      returning id
    `
    expect(rebuilt?.id).toBe(ids.rebuiltAsset)
    const audits = await sql<Array<{ action: string }>>`
      select action from audit_logs
      where target_id in (${ids.exportJob}, ${ids.abandonedImport}, ${ids.retainedImport}, ${ids.orphanAsset})
    `
    expect(audits.map((row) => row.action)).toEqual(
      expect.arrayContaining(['tts_transfer_object.purged', 'audio_asset.object_deleted']),
    )
  })
})
