import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { expect, it } from 'vitest'

it('applies the audio package migration with legacy audio and wordbook import rows present', async () => {
  const url = new URL(process.env.DATABASE_URL ?? '')
  expect(url.pathname).toBe('/contexta_test')
  url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
  url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
  url.searchParams.delete('search_path')
  const namespace = `upgrade_audio_${randomUUID().replaceAll('-', '')}`
  const db = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  const directory = await mkdtemp(join(tmpdir(), 'contexta-audio-upgrade-'))
  const journalPath = join(directory, 'meta/_journal.json')
  const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'))
  const migration = journal.entries.findIndex(
    ({ tag }: { tag: string }) => tag === '0021_audio_package_scale',
  )
  expect(migration).toBeGreaterThan(0)
  try {
    await db`create schema ${db(namespace)}`
    await db`set search_path = ${db(namespace)}`
    await mkdir(join(directory, 'meta'))
    for (const { tag } of journal.entries.slice(0, migration + 1)) {
      const file = `${tag}.sql`
      const source = await readFile(join('drizzle', file), 'utf8')
      await writeFile(
        join(directory, file),
        source.replaceAll('"public"', `"${namespace}"`).replaceAll('public.', `${namespace}.`),
      )
    }
    const options = { migrationsFolder: directory, migrationsSchema: namespace }
    await writeFile(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, migration) }),
    )
    await migrate(drizzle(db), options)
    await db`insert into admin_users(id,name,email,email_verified,role) values ('migration-admin','Migration fixture','migration@example.test',true,'admin')`
    const hash = 'a'.repeat(64)
    await db`
      insert into tts_import_jobs (status, storage_backend, object_key, sha256, byte_size,
        requested_by_admin_user_id, available_at, upload_completed_at)
      values ('pending','local','tts/imports/legacy.zip',${hash},67108864,'migration-admin',now(),null),
        ('succeeded','local','content-migrations/legacy.zip',${hash},42,'migration-admin',now(),now())
    `
    await writeFile(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, migration + 1) }),
    )
    await migrate(drizzle(db), options)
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
    await db`drop schema if exists ${db(namespace)} cascade`
    await db.end()
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
