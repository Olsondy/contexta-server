import { readFile } from 'node:fs/promises'
import postgres from 'postgres'
import { expect, it } from 'vitest'
import { captureCatalog } from '../scripts/db/content-theme-catalog'

it('upgrades the ADR 0124 baseline to the folded catalog with legacy import rows present', async () => {
  const namespace = process.env.CONTEXTA_TEST_SCHEMA
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (url.pathname !== '/contexta_test' || !namespace?.startsWith('integration_')) {
    throw new Error('Audio package upgrade tests require the isolated contexta_test schema')
  }
  url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
  url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
  const db = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  try {
    const catalog = await captureCatalog(db, namespace)
    // Restore the ADR 0124 definitions of the affected objects in the private schema.
    await db.unsafe(`
      DROP TABLE tts_bulk_export_packages;
      DROP INDEX tts_import_jobs_resume_idx;
      ALTER TABLE tts_import_jobs DROP CONSTRAINT tts_import_jobs_multipart_facts,
        DROP CONSTRAINT tts_import_jobs_received_bytes,
        DROP CONSTRAINT tts_import_jobs_byte_size;
      ALTER TABLE tts_import_jobs DROP COLUMN upload_id, DROP COLUMN upload_fingerprint,
        DROP COLUMN received_bytes, ALTER COLUMN sha256 SET NOT NULL,
        ADD CONSTRAINT tts_import_jobs_byte_size CHECK (byte_size between 1 and 67108864);
    `)
    const ledger = await db`select * from __drizzle_migrations order by id`
    await db`insert into admin_users(id,name,email,email_verified,role) values ('migration-admin','Migration fixture','migration@example.test',true,'admin')`
    const hash = 'a'.repeat(64)
    await db`
      insert into tts_import_jobs (status, storage_backend, object_key, sha256, byte_size,
        requested_by_admin_user_id, available_at, upload_completed_at)
      values ('pending','local','tts/imports/legacy.zip',${hash},67108864,'migration-admin',now(),null),
        ('succeeded','local','content-migrations/legacy.zip',${hash},42,'migration-admin',now(),now())
    `
    expect(await captureCatalog(db, namespace)).not.toEqual(catalog)
    await db.unsafe(await readFile('scripts/db/upgrade-audio-package-scale.sql', 'utf8'))
    // Real databases grant these through the migrator's default privileges.
    await db`grant select, insert, update, delete on tts_bulk_export_packages to ${db(process.env.CONTEXTA_APP_ROLE ?? '')}`
    await db`grant select on tts_bulk_export_packages to ${db(process.env.CONTEXTA_MCP_READER_ROLE ?? '')}`
    expect(await captureCatalog(db, namespace)).toEqual(catalog)
    expect(await db`select * from __drizzle_migrations order by id`).toEqual(ledger)
    expect(
      await db`select object_key, sha256, upload_id, byte_size from tts_import_jobs order by object_key`,
    ).toEqual([
      { object_key: 'content-migrations/legacy.zip', sha256: hash, upload_id: null, byte_size: 42 },
      {
        object_key: 'tts/imports/legacy.zip',
        sha256: hash,
        upload_id: null,
        byte_size: 67_108_864,
      },
    ])
    await db`
      insert into tts_import_jobs (storage_backend, object_key, upload_id, upload_fingerprint,
        byte_size, requested_by_admin_user_id, available_at)
      values ('local','tts/imports/large.zip','upload',${hash},2000000000,'migration-admin',now())
    `
    await expect(
      db`update tts_import_jobs set byte_size = 2000000001 where object_key = 'tts/imports/large.zip'`,
    ).rejects.toMatchObject({ constraint_name: 'tts_import_jobs_byte_size' })
  } finally {
    await db.end()
  }
}, 60_000)
