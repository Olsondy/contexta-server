import { sql } from 'drizzle-orm'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type { MigrationHandle } from './database'
import type { MigrationGroup } from './import-package'

/** Facts the import can reuse or change, read before applying a group's choices. */
export async function migrationTargetDigest(tx: MigrationHandle, group: MigrationGroup) {
  return (await migrationTargetState(tx, group)).digest
}

/**
 * `ownDigest` leaves out what every wordbook with the same word shares: active words and their
 * pronunciations. Importing another package changes those without anyone editing this wordbook.
 */
export async function migrationTargetState(tx: MigrationHandle, group: MigrationGroup) {
  const manifest = group.manifest
  const selection = JSON.stringify({
    words: manifest.words.map(({ id, normalizedLemma }) => ({ id, lemma: normalizedLemma })),
    purposes: manifest.learningPurposes.map(({ id, code, normalizedName }) => ({
      id,
      code,
      name: normalizedName,
    })),
    themes: manifest.contentThemes.map(({ id, normalizedName }) => ({ id, name: normalizedName })),
    scopes: manifest.contentThemeScopeRevisions.map(({ id }) => id),
    legacyPronunciation:
      manifest.pronunciations?.some(({ binding }) => binding.phonetic === undefined) ?? false,
    books: manifest.wordbooks.map(({ id, code }) => ({ id, code })),
  })
  const [row] = await tx.execute<{ facts: unknown; own: unknown }>(sql`
    with input as (select ${selection}::jsonb as value),
    target_words as (
      select w.id, w.lemma, w.normalized_lemma, w.archived_at
      from words w where exists (select from input, jsonb_array_elements(value->'words') spec
        where w.id = (spec->>'id')::uuid or w.normalized_lemma = spec->>'lemma')
    ),
    target_purposes as (
      select p.id, p.code, p.normalized_name from learning_purposes p
      where exists (select from input, jsonb_array_elements(value->'purposes') spec
        where p.id = (spec->>'id')::uuid or p.code = spec->>'code' or p.normalized_name = spec->>'name')
    ),
    target_themes as (
      select t.id, t.normalized_name from content_themes t
      where exists (select from input, jsonb_array_elements(value->'themes') spec
        where t.id = (spec->>'id')::uuid or t.normalized_name = spec->>'name')
    ),
    target_scopes as (
      select s.id, s.theme_id, s.revision_number, s.description, s.scenes
      from content_theme_scope_revisions s
      where s.theme_id in (select id from target_themes)
        or s.id in (select scope_id::uuid from input i, jsonb_array_elements_text(i.value->'scopes') scope_id)
    ),
    target_books as (
      select b.id, b.code, b.theme_id, b.purpose_id, b.archived_at from wordbooks b
      where exists (select from input, jsonb_array_elements(value->'books') spec
        where b.id = (spec->>'id')::uuid or b.code = spec->>'code')
    ),
    target_members as (
      select id, wordbook_id, word_id, position, archived_at from wordbook_words
      where wordbook_id in (select id from target_books)
    ),
    target_revisions as (
      select r.id, r.word_id, r.purpose_id, r.theme_id, r.theme_scope_revision_id,
        r.revision_number, r.content_hash, r.status, r.updated_at
      from word_revisions r where r.word_id in (select id from target_words)
        and (
          (r.purpose_id in (select id from target_purposes)
            and r.theme_id in (select id from target_themes))
          or (select (value->>'legacyPronunciation')::boolean from input)
        )
    ),
    target_audio as (
      select b.id, b.word_revision_id, b.slot_instance_key, b.source_text_hash, b.status,
        b.binding_version, a.id as asset_id, a.sha256, a.object_deleted_at
      from revision_audio_bindings b join audio_assets a on a.id = b.audio_asset_id
      where b.word_revision_id in (select id from target_revisions)
        and b.status in ('active','stale')
    ),
    target_pronunciations as (
      select b.id, b.word_id, b.accent, b.reading_key, b.source_text_hash, b.status,
        b.binding_version, a.id as asset_id, a.sha256, a.object_deleted_at
      from word_pronunciation_bindings b join audio_assets a on a.id = b.audio_asset_id
      where b.word_id in (select id from target_words) and b.status in ('active','stale')
    )
    select jsonb_build_array(
      (select jsonb_agg(w order by w.id) from target_words w where w.archived_at is not null),
      (select jsonb_agg(p order by p.id) from target_purposes p),
      (select jsonb_agg(t order by t.id) from target_themes t),
      (select jsonb_agg(s order by s.id) from target_scopes s),
      (select jsonb_agg(b order by b.id) from target_books b),
      (select jsonb_agg(m order by m.id) from target_members m),
      (select jsonb_agg(r order by r.id) from target_revisions r),
      (select jsonb_agg(a order by a.id) from target_audio a)
    ) as own, jsonb_build_array(
      (select jsonb_agg(w order by w.id) from target_words w),
      (select jsonb_agg(p order by p.id) from target_purposes p),
      (select jsonb_agg(t order by t.id) from target_themes t),
      (select jsonb_agg(s order by s.id) from target_scopes s),
      (select jsonb_agg(b order by b.id) from target_books b),
      (select jsonb_agg(m order by m.id) from target_members m),
      (select jsonb_agg(r order by r.id) from target_revisions r),
      (select jsonb_agg(a order by a.id) from target_audio a),
      (select jsonb_agg(p order by p.id) from target_pronunciations p)
    ) as facts
  `)
  return {
    digest: stableGenerationHash({ version: 1, facts: row?.facts }),
    ownDigest: stableGenerationHash({ version: 1, facts: row?.own }),
  }
}
