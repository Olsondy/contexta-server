import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import postgres from 'postgres'
import { expect, it } from 'vitest'
import { captureCatalog } from '../scripts/db/content-theme-catalog'
import {
  applyContentThemeCutover,
  captureData,
  captureOwnership,
  captureRegistration,
  fingerprint,
} from '../scripts/db/content-theme-cutover'
import { synchronizeContentThemeLedger } from '../scripts/db/content-theme-ledger'

it('upgrades existing content structure without classifying history and enforces new ownership', async () => {
  if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test')
    throw new Error('Test database required')
  const namespace = process.env.CONTEXTA_TEST_SCHEMA
  if (!namespace?.startsWith('integration_')) throw new Error('Isolated schema required')
  const url = new URL(process.env.DATABASE_URL ?? '')
  url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
  url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
  const sql = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  try {
    const canonicalMigrations = readMigrationFiles({ migrationsFolder: 'drizzle' })
    const domainBaselines = canonicalMigrations.slice(0, 7)
    const laterMigrations = canonicalMigrations.slice(7)
    const finalCatalog = await captureCatalog(sql, namespace)
    // The cutover targets the seven domain baselines; undo later migrations to recreate that state.
    await sql.unsafe(`
      DROP TABLE tts_bulk_export_packages;
      DROP INDEX tts_import_jobs_resume_idx;
      ALTER TABLE tts_import_jobs DROP CONSTRAINT tts_import_jobs_multipart_facts,
        DROP CONSTRAINT tts_import_jobs_received_bytes,
        DROP CONSTRAINT tts_import_jobs_byte_size;
      ALTER TABLE tts_import_jobs DROP COLUMN upload_id, DROP COLUMN upload_fingerprint,
        DROP COLUMN received_bytes, ALTER COLUMN sha256 SET NOT NULL,
        ADD CONSTRAINT tts_import_jobs_byte_size CHECK (byte_size between 1 and 67108864);
      DROP TABLE content_transfer_pushes, content_transfer_push_nonces, content_transfer_targets,
        content_transfer_sender_keys;
      DROP TABLE content_transfer_import_details;
      DROP TABLE content_transfer_previews, content_transfer_uploads;
      DROP TABLE content_transfer_receiver_keys;
      DROP TABLE content_transfer_deliveries, content_transfer_runs, content_transfer_packages;
      ALTER TABLE learner_accounts DROP COLUMN acquisition_share_challenge_id;
      DROP TABLE share_challenges;
      ALTER TABLE generation_model_versions DROP COLUMN thinking_mode;
      DROP TABLE purchase_order_events, purchase_order_keys, purchase_reconciliations,
        purchase_refunds, purchase_orders;
      DROP FUNCTION reject_purchase_history_mutation();
      DROP TABLE wordbook_entitlements, redemption_failures, redemption_codes,
        redemption_code_batches;
      ALTER TABLE wordbooks DROP COLUMN access_tier;
      DROP TABLE user_agreement_acceptances;
      DROP TABLE card_reading_likes;
      DROP TABLE word_learning_priorities;
      DROP TABLE word_learning_priority_assessments;
      DROP FUNCTION prevent_learning_priority_assessment_mutation();
      DROP TABLE content_question_reports;
      DROP TABLE content_quality_reports;
      DROP INDEX word_revisions_content_scope_idx;
      CREATE INDEX word_revisions_content_scope_idx ON word_revisions
        USING btree (word_id, purpose_id, theme_id, revision_number);
      CREATE UNIQUE INDEX word_revisions_word_revision_idx ON word_revisions
        USING btree (word_id, revision_number);
    `)
    const appliedLedger = await sql<
      { id: number }[]
    >`select id from __drizzle_migrations order by id`
    await sql`delete from __drizzle_migrations where id in ${sql(
      appliedLedger.slice(domainBaselines.length).map((row) => row.id),
    )}`
    const baseline = await captureCatalog(sql, namespace)
    // Restore the pre-theme shape in this file's private baseline schema only.
    await sql.unsafe(`
      DROP TABLE content_theme_scope_revisions CASCADE;
      DROP TABLE content_themes CASCADE;
      ALTER TABLE wordbooks DROP COLUMN theme_id CASCADE;
      ALTER TABLE word_revisions DROP COLUMN theme_id CASCADE,
        DROP COLUMN theme_scope_revision_id, DROP COLUMN creation_method;
      ALTER TABLE generation_batch_purposes DROP COLUMN theme_id CASCADE,
        DROP COLUMN theme_scope_revision_id;
      DROP FUNCTION protect_content_theme_identity() CASCADE;
      DROP FUNCTION protect_content_scope_binding() CASCADE;
      DROP FUNCTION protect_generation_group_binding() CASCADE;
      ALTER TABLE words ADD COLUMN source_id uuid NOT NULL REFERENCES content_sources(id);
    `)
    const [admin] = await sql`select id from admin_users limit 1`
    if (!admin) throw new Error('Administrator fixture missing')
    const [source] =
      await sql`insert into content_sources(name,kind,license_note,created_by_admin_user_id)
      values ('Legacy source','manual','Original',${admin.id}) returning id`
    const [purpose] = await sql`insert into learning_purposes(code,name,normalized_name)
      values ('upgrade-purpose','Upgrade','upgrade') returning id`
    if (!source || !purpose) throw new Error('Fixtures missing')
    const [word] =
      await sql`insert into words(lemma,normalized_lemma,source_id,created_by_admin_user_id)
      values ('legacy','legacy',${source.id},${admin.id}) returning id`
    if (!word) throw new Error('Word missing')
    await sql`insert into wordbooks(code,name,purpose_id,cover_preset_key,created_by_admin_user_id)
      values ('legacy-book','Legacy book',${purpose.id},'arch-book',${admin.id})`
    await sql`insert into word_revisions(word_id,purpose_id,revision_number,created_by_admin_user_id)
      values (${word.id},${purpose.id},1,${admin.id})`
    const snapshot = async () => ({
      words: await sql`select to_jsonb(w) as data from words w order by id`,
      books: await sql`select to_jsonb(b)-'theme_id' as data from wordbooks b order by id`,
      revisions: await sql`select to_jsonb(r)-'theme_id'-'theme_scope_revision_id'-'creation_method'
        as data from word_revisions r order by id`,
      ledger: await sql`select * from __drizzle_migrations order by id`,
    })
    const before = await snapshot()
    const script = (await readFile('scripts/db/upgrade-content-theme-structure.sql', 'utf8'))
      .replaceAll('"public"', `"${namespace}"`)
      .replaceAll('public.', `${namespace}.`)
      .replaceAll("table_schema = 'public'", `table_schema = '${namespace}'`)
    await sql.unsafe(script)
    await sql.unsafe(script)
    // The private integration schema has explicit grants instead of public's bootstrap defaults.
    await sql.unsafe(
      `grant select,insert,update,delete on content_themes,content_theme_scope_revisions to "${process.env.CONTEXTA_APP_ROLE}"`,
    )
    await sql.unsafe(
      `grant select on content_themes,content_theme_scope_revisions to "${process.env.CONTEXTA_MCP_READER_ROLE}"`,
    )
    expect(await snapshot()).toEqual(before)
    expect(await sql`select * from content_themes`).toHaveLength(0)
    expect(await sql`select * from content_theme_scope_revisions`).toHaveLength(0)
    expect((await sql`select theme_id,creation_method from word_revisions`)[0]).toMatchObject({
      theme_id: null,
      creation_method: null,
    })
    await sql`update word_revisions set note='Legacy edit' where word_id=${word.id}`
    await expect(sql`insert into wordbooks(code,name,purpose_id,cover_preset_key,created_by_admin_user_id)
      values ('missing-theme','Invalid',${purpose.id},'arch-book',${admin.id})`).rejects.toMatchObject(
      {
        code: '23502',
      },
    )
    await expect(sql`insert into generation_batch_purposes(generation_batch_id,purpose_id,wordbook_id,selection_snapshot_id)
      values (${randomUUID()},${purpose.id},${randomUUID()},${randomUUID()})`).rejects.toMatchObject(
      { code: '23502' },
    )
    const [theme] =
      await sql`insert into content_themes(name,normalized_name,created_by_admin_user_id)
      values ('New theme','new theme',${admin.id}) returning id`
    if (!theme) throw new Error('Theme missing')
    const [scope] =
      await sql`insert into content_theme_scope_revisions(theme_id,revision_number,scenes,created_by_admin_user_id)
      values (${theme.id},1,'["Campus"]',${admin.id}) returning id`
    if (!scope) throw new Error('Scope missing')
    const newWordId = randomUUID()
    await sql`insert into words(id,lemma,normalized_lemma,created_by_admin_user_id)
      values (${newWordId},'new','new',${admin.id})`
    await sql`insert into wordbooks(code,name,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
      values ('new-book','New book',${purpose.id},${theme.id},'arch-book',${admin.id})`
    await expect(sql`insert into word_revisions(word_id,purpose_id,theme_id,revision_number,created_by_admin_user_id)
      values (${newWordId},${purpose.id},${theme.id},1,${admin.id})`).rejects.toMatchObject({
      code: '23502',
    })
    await expect(sql`insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id)
      values (${newWordId},${purpose.id},${theme.id},${randomUUID()},1,${admin.id})`).rejects.toMatchObject(
      { code: '23503' },
    )
    await sql`insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,revision_number,created_by_admin_user_id)
      values (${newWordId},${purpose.id},${theme.id},${scope.id},1,${admin.id})`
    await expect(
      sql`update wordbooks set theme_id=null where code='new-book'`,
    ).rejects.toMatchObject({ code: '55000' })
    const registration = await captureRegistration(sql)
    expect(registration).toHaveLength(2)
    expect(registration?.find((entry) => entry.word_id === word.id)?.registration_source.id).toBe(
      source.id,
    )
    const manifest = async () => ({
      operation: 'cutover-integration',
      database: 'contexta_test',
      actorId: String(admin.id),
      backupSha256: 'fixture-backup-only',
      registrationHash: fingerprint(registration),
      registrationCount: registration?.length ?? 0,
      data: await captureData(sql),
      ownership: await captureOwnership(sql),
    })
    // Unknown ownership blocks the entire transaction, including the source-column removal.
    await expect(applyContentThemeCutover(sql, await manifest(), registration)).rejects.toThrow(
      'Unresolved content ownership',
    )
    expect(await captureRegistration(sql)).toEqual(registration)
    await sql`alter table wordbooks disable trigger wordbooks_scope_immutable`
    await sql`alter table word_revisions disable trigger word_revisions_scope_immutable`
    await sql`update wordbooks set theme_id=${theme.id} where theme_id is null`
    await sql`update word_revisions set theme_id=${theme.id},theme_scope_revision_id=${scope.id},
      creation_method='manual' where theme_id is null`
    await sql`alter table wordbooks enable trigger wordbooks_scope_immutable`
    await sql`alter table word_revisions enable trigger word_revisions_scope_immutable`
    const approved = await manifest()
    await expect(applyContentThemeCutover(sql, approved, [])).rejects.toThrow(
      'Registration archive fingerprint mismatch',
    )
    await sql`update words set lemma='Legacy changed' where id=${word.id}`
    await expect(applyContentThemeCutover(sql, approved, registration)).rejects.toThrow(
      'Stale registration manifest',
    )
    await sql`update words set lemma='legacy' where id=${word.id}`
    await applyContentThemeCutover(sql, approved, registration, { rollback: true })
    expect(await captureRegistration(sql)).toEqual(registration)
    expect(await captureData(sql)).toEqual(approved.data)
    expect(await applyContentThemeCutover(sql, approved, registration)).toMatchObject({
      applied: true,
    })
    expect(await captureRegistration(sql)).toBeNull()
    expect(await applyContentThemeCutover(sql, approved, registration)).toMatchObject({
      applied: false,
    })
    expect(await captureCatalog(sql, namespace)).toEqual(baseline)
    const ledger = await sql<{ id: number; hash: string; created_at: string }[]>`
      select * from __drizzle_migrations order by id`
    await sql`update __drizzle_migrations set hash='old-baseline',created_at=created_at-100`
    const oldLedger = await sql<typeof ledger>`select * from __drizzle_migrations order by id`
    const [originalCheck] =
      await sql`select pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid='word_revisions'::regclass and conname='word_revisions_creation_method_check'`
    await sql`alter table word_revisions drop constraint word_revisions_creation_method_check`
    await sql`alter table word_revisions add constraint word_revisions_creation_method_check
      check (creation_method in ('manual','agent','import','unexpected'))`
    await expect(
      synchronizeContentThemeLedger(sql, baseline, oldLedger, {
        schema: namespace,
        ledgerSchema: namespace,
      }),
    ).rejects.toThrow('Actual schema differs')
    expect(await sql`select * from __drizzle_migrations order by id`).toEqual(oldLedger)
    await sql`alter table word_revisions drop constraint word_revisions_creation_method_check`
    await sql.unsafe(`alter table word_revisions add constraint word_revisions_creation_method_check
      ${originalCheck?.definition}`)
    expect(
      await synchronizeContentThemeLedger(sql, baseline, oldLedger, {
        schema: namespace,
        ledgerSchema: namespace,
      }),
    ).toEqual({ updated: true })
    expect(await sql`select * from __drizzle_migrations order by id`).toEqual(
      domainBaselines.map((migration, index) => ({
        id: ledger[index]?.id,
        hash: migration.hash,
        created_at: String(migration.folderMillis),
      })),
    )
    await expect(sql`insert into wordbooks(code,name,purpose_id,cover_preset_key,created_by_admin_user_id)
      values ('final-invalid','Missing theme',${purpose.id},'arch-book',${admin.id})`).rejects.toMatchObject(
      {
        code: '23502',
      },
    )
    // Migrations after the baselines then run normally and reach the empty-database structure.
    // Same rewrite and grants as the isolated-database setup applies to every migration.
    for (const migration of laterMigrations) {
      for (const statement of migration.sql) {
        await sql.unsafe(
          statement.replaceAll('"public"', `"${namespace}"`).replaceAll('public.', `${namespace}.`),
        )
      }
    }
    await sql.unsafe(
      `grant select, insert, update, delete on all tables in schema "${namespace}" to "${process.env.CONTEXTA_APP_ROLE}"`,
    )
    await sql.unsafe(
      `grant select on all tables in schema "${namespace}" to "${process.env.CONTEXTA_MCP_READER_ROLE}"`,
    )
    await sql.unsafe(
      `grant usage, select on all sequences in schema "${namespace}" to "${process.env.CONTEXTA_APP_ROLE}"`,
    )
    expect(await captureCatalog(sql, namespace)).toEqual(finalCatalog)
  } finally {
    await sql.end()
  }
}, 60_000)
