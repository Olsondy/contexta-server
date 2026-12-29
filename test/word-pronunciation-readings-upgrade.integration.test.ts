import { readFile } from 'node:fs/promises'
import postgres from 'postgres'
import { expect, it } from 'vitest'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import { readingKey } from '@/modules/content/tts/reading-key'
import { captureCatalog } from '../scripts/db/content-theme-catalog'
import { createTestContentTheme } from './fixtures/content-theme'

const sameReadings = [
  ['/ɛmˈpɪrɪkəl/', '/ɛmˈpɪɹɪkəl/'],
  ['/ɪˈmɝːdʒənsi/', '[ɪˈmɜːrdʒənsi]'],
  ['/daɪˈmenʃən/', 'daɪˈmɛnʃən'],
  ['/aʊ tʃ (r) n̩/', '[aʊ tʃ n]'],
] as const
const differentReadings = [
  ['/kənˈtent/', '/ˈkɑːntent/'],
  ['/ˈɡrædʒueɪt/', '/ˈɡrædʒuət/'],
  ['/daɪˈmenʃən/', '/dɪˈmɛnʃən/'],
] as const

it('upgrades ADR 0117 data to the folded catalog and keeps the ledger and reading facts', async () => {
  const namespace = process.env.CONTEXTA_TEST_SCHEMA
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (url.pathname !== '/contexta_test' || !namespace?.startsWith('integration_')) {
    throw new Error('Pronunciation upgrade tests require the isolated contexta_test schema')
  }
  url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
  url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
  const sql = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  try {
    const catalog = await captureCatalog(sql, namespace)
    // Restore the ADR 0117 definitions of the affected objects in the private schema.
    await sql.unsafe(`
      ALTER TABLE tts_job_items DROP COLUMN phonetic, DROP COLUMN reading_key;
      ALTER TABLE tts_import_items DROP COLUMN phonetic, DROP COLUMN reading_key;
      ALTER TABLE word_pronunciation_bindings DROP COLUMN phonetic, DROP COLUMN reading_key;
      ALTER TABLE tts_bulk_export_items DROP COLUMN phonetic,
        DROP CONSTRAINT tts_bulk_export_items_audio_file_shape;
      ALTER TABLE tts_bulk_export_items ADD CONSTRAINT tts_bulk_export_items_audio_file_shape
        CHECK (audio_file ~ '^audio/[a-z0-9]+(-[a-z0-9]+)*/(pron/(us|uk)|v[1-9][0-9]*(-[1-9][0-9]*)?/(pron/(us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\\.mp3$');
      ALTER TABLE tts_bulk_export_jobs ALTER COLUMN schema_version SET DEFAULT 'tts-export-package.v2',
        DROP CONSTRAINT tts_bulk_export_jobs_schema_version;
      ALTER TABLE tts_bulk_export_jobs ADD CONSTRAINT tts_bulk_export_jobs_schema_version
        CHECK (schema_version in ('tts-export-package.v2', 'tts-export-package.v3'));
      CREATE UNIQUE INDEX tts_job_items_job_word_accent_idx ON tts_job_items(tts_job_id,word_id,accent);
      CREATE UNIQUE INDEX tts_job_items_active_word_source_idx ON tts_job_items(word_id,accent,source_text_hash)
        WHERE word_id IS NOT NULL AND status IN ('pending','running');
      CREATE UNIQUE INDEX word_pronunciation_bindings_version_idx ON word_pronunciation_bindings(word_id,accent,binding_version);
      CREATE UNIQUE INDEX word_pronunciation_bindings_current_idx ON word_pronunciation_bindings(word_id,accent)
        WHERE status IN ('active','stale');
    `)
    const ledger = await sql`select * from __drizzle_migrations order by id`
    const [admin] = await sql<{ id: string }[]>`select id from admin_users limit 1`
    if (!admin) throw new Error('Missing administrator fixture')
    const { themeId, scopeId } = await createTestContentTheme(sql, admin.id)
    const [purpose] = await sql<
      { id: string }[]
    >`insert into learning_purposes(code,name,normalized_name)
      values ('upgrade','Upgrade','upgrade') returning id`
    const [job] = await sql<
      { id: string }[]
    >`insert into tts_jobs(trigger,status,execution_snapshot,requested_by_admin_user_id)
      values ('manual','succeeded','{}',${admin.id}) returning id`
    if (!purpose || !job) throw new Error('Missing audio upgrade fixture')
    const [asset] = await sql<{ id: string }[]>`insert into audio_assets
      (storage_backend,bucket_role,object_key,sha256,mime_type,byte_size,duration_ms,source_type,source_ref_id)
      values ('fake','media','tts/upgrade.mp3',${'a'.repeat(64)},'audio/mpeg',100,100,'tts_generation',${job.id}) returning id`
    if (!asset) throw new Error('Missing media fixture')

    const examples = [
      ...sameReadings.flat(),
      ...differentReadings.flat(),
      ' /ˈkɑːntent/ ',
      '—',
      null,
    ]
    for (const [index, phonetic] of examples.entries()) {
      const lemma = `upgrade-${index}`
      const [word] = await sql<
        { id: string }[]
      >`insert into words(lemma,normalized_lemma,created_by_admin_user_id)
        values (${lemma},${lemma},${admin.id}) returning id`
      if (!word) throw new Error('Missing word fixture')
      if (phonetic !== null) {
        for (const [number, us] of [
          [1, phonetic],
          [2, '/not-the-default/'],
        ] as const) {
          const [revision] = await sql<{ id: string }[]>`insert into word_revisions
            (word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,status,created_by_admin_user_id,created_at)
            values (${word.id},${purpose.id},${themeId},${scopeId},${number},${number === 1 ? 'approved' : 'draft'},${admin.id}, now() + ${number} * interval '1 day') returning id`
          if (!revision) throw new Error('Missing pronunciation revision fixture')
          await sql`insert into revision_content_modules
            (word_revision_id,module_type,module_key,schema_version,position,payload,content_hash)
            values (${revision.id},'pronunciation','pronunciation','pronunciation.v1',1,
              ${sql.json({ ipa: us, us, uk: us })},${'b'.repeat(64)})`
        }
      }
      const hash = stableGenerationHash(lemma)
      const [item] = await sql<{ id: string }[]>`insert into tts_job_items
        (tts_job_id,word_id,position,slot_key,slot_instance_key,source_text,source_text_hash,
          capability_hash,capability_snapshot,language,accent,status)
        values (${job.id},${word.id},${index + 1},'word.pronunciation.us','word.pronunciation.us',
          ${lemma},${hash},${'a'.repeat(64)},'{}','en','american','succeeded') returning id`
      if (!item) throw new Error('Missing job item fixture')
      await sql`insert into word_pronunciation_bindings
        (word_id,accent,source_text_hash,audio_asset_id,bound_by_tts_job_item_id,binding_version,status)
        values (${word.id},'american',${hash},${asset.id},${item.id},1,'superseded'),
          (${word.id},'american',${hash},${asset.id},${item.id},2,'active')`
    }

    const bindingHistory = await sql`select * from word_pronunciation_bindings order by id`
    expect(await captureCatalog(sql, namespace)).not.toEqual(catalog)
    const upgrade = await readFile('scripts/db/upgrade-word-pronunciation-readings.sql', 'utf8')
    await sql.unsafe(upgrade)
    expect(await captureCatalog(sql, namespace)).toEqual(catalog)
    expect(await sql`select * from __drizzle_migrations order by id`).toEqual(ledger)
    const backfilled = await sql`select * from word_pronunciation_bindings order by id`
    expect(backfilled.map(({ reading_key: _key, phonetic: _phonetic, ...row }) => row)).toEqual(
      bindingHistory,
    )
    const expected = examples.map((value) => ({
      reading_key: readingKey(value),
      phonetic: readingKey(value) ? value?.trim() : null,
    }))
    expect(await sql`select reading_key,phonetic from tts_job_items order by position`).toEqual(
      expected,
    )
    expect(
      await sql`select p.reading_key,p.phonetic from word_pronunciation_bindings p
      join tts_job_items i on i.id=p.bound_by_tts_job_item_id order by i.position,p.binding_version`,
    ).toEqual(expected.flatMap((reading) => [reading, reading]))
    for (const [left, right] of sameReadings) expect(readingKey(left)).toBe(readingKey(right))
    for (const [left, right] of differentReadings)
      expect(readingKey(left)).not.toBe(readingKey(right))
  } finally {
    await sql.end()
  }
})
