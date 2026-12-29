-- In-place upgrade from the ADR 0117 baseline to ADR 0124.
-- Run once as the environment's migrator. This transaction leaves the ledger intact.
BEGIN;

-- section: columns
ALTER TABLE "tts_bulk_export_jobs" ALTER COLUMN "schema_version" SET DEFAULT 'tts-export-package.v4';
ALTER TABLE "tts_bulk_export_items" ADD COLUMN "phonetic" text;
ALTER TABLE "tts_import_items" ADD COLUMN "phonetic" text;
ALTER TABLE "tts_import_items" ADD COLUMN "reading_key" text DEFAULT '' NOT NULL;
ALTER TABLE "tts_job_items" ADD COLUMN "phonetic" text;
ALTER TABLE "tts_job_items" ADD COLUMN "reading_key" text DEFAULT '' NOT NULL;
ALTER TABLE "word_pronunciation_bindings" ADD COLUMN "phonetic" text;
ALTER TABLE "word_pronunciation_bindings" ADD COLUMN "reading_key" text DEFAULT '' NOT NULL;

-- section: reading-key
CREATE FUNCTION pg_temp.pronunciation_reading_key(phonetic text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  key text := replace(normalize(coalesce(phonetic, ''), NFD), U&'\0329', '');
  stress_position integer;
  syllables_before_stress integer := 0;
BEGIN
  key := regexp_replace(key, '\([^)]*\)', '', 'g');
  key := translate(key, '/[]"''“”.ː‿' || U&'\032C', '');
  key := regexp_replace(key, U&'[\0009\000A\000B\000C\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]', '', 'g');
  key := translate(key, 'ɡɹɻɫɾɐ', 'grrltə');
  key := replace(key, 'ʤ', 'dʒ');
  key := replace(key, 'ʧ', 'tʃ');
  key := replace(key, 'ɝ', 'ɜr');
  key := replace(key, 'ɚ', 'ər');
  key := replace(key, 'rr', 'r');
  key := replace(key, 'ɛ', 'e');
  key := replace(key, 'eɪ', 'A');
  key := replace(key, 'aɪ', 'I');
  key := replace(key, 'ɔɪ', 'Y');
  key := replace(key, 'aʊ', 'W');
  key := regexp_replace(key, '[oə]ʊ', 'O', 'g');
  key := replace(key, 'o', 'O');
  key := replace(key, 'eə', 'e');
  key := translate(key, 'ɒɔɜu', 'ɑɑəʊ');

  stress_position := strpos(key, 'ˈ');
  IF stress_position > 1 THEN
    SELECT count(*) INTO syllables_before_stress
    FROM regexp_matches(left(key, stress_position - 1), '[AIYWOaeiæɑəɪʊʌ]+', 'g');
  END IF;

  key := translate(key, 'ˈˌ', '');
  key := replace(key, 'ntʃ', 'nʃ');
  key := regexp_replace(key, 'er|ær', 'ær', 'g');
  key := regexp_replace(key, '[əɪi]+', 'ə', 'g');
  key := regexp_replace(key, 'ə([lnm])', '\1', 'g');
  IF key COLLATE "C" !~ '[A-Za-zÀ-ÖØ-öø-ʯ]' THEN RETURN ''; END IF;
  RETURN syllables_before_stress::text || ':' || key;
END;
$$;

-- section: backfill
CREATE TEMP TABLE pronunciation_reading_backfill ON COMMIT DROP AS
WITH defaults AS (
  SELECT DISTINCT ON (r.word_id) r.word_id, m.payload
  FROM word_revisions r
  LEFT JOIN revision_content_modules m ON m.word_revision_id = r.id
    AND m.module_type = 'pronunciation' AND m.schema_version = 'pronunciation.v1'
  WHERE r.status = 'approved' OR m.id IS NOT NULL
  ORDER BY r.word_id, (r.status = 'approved') DESC, r.created_at DESC,
    r.revision_number DESC, r.id, m.position
), valid AS (
  SELECT word_id,
    CASE WHEN jsonb_typeof(payload) = 'object' THEN payload ELSE '{}'::jsonb END AS payload
  FROM defaults
), unpacked AS (
  SELECT word_id, accent, btrim(payload->>locale,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') AS phonetic
  FROM valid CROSS JOIN (VALUES ('american', 'us'), ('british', 'uk')) AS accents(accent, locale)
  WHERE payload - ARRAY['ipa', 'us', 'uk'] = '{}'::jsonb
    AND NOT EXISTS (
      SELECT 1 FROM unnest(ARRAY['ipa', 'us', 'uk']) AS field(name)
      WHERE jsonb_typeof(payload->field.name) IS DISTINCT FROM 'string'
        OR char_length(btrim(payload->>field.name,
          U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) NOT BETWEEN 1 AND 20000
    )
), readings AS (
  SELECT *, pg_temp.pronunciation_reading_key(phonetic) AS reading_key FROM unpacked
)
SELECT word_id, accent, phonetic, reading_key FROM readings WHERE reading_key <> '';

ALTER TABLE pronunciation_reading_backfill ADD PRIMARY KEY (word_id, accent);

UPDATE word_pronunciation_bindings AS binding SET phonetic = r.phonetic, reading_key = r.reading_key
FROM pronunciation_reading_backfill r
WHERE r.word_id = binding.word_id AND r.accent = binding.accent;

UPDATE tts_job_items AS item SET phonetic = r.phonetic, reading_key = r.reading_key
FROM pronunciation_reading_backfill r
WHERE r.word_id = coalesce(item.word_id, (SELECT word_id FROM word_revisions WHERE id = item.word_revision_id))
  AND r.accent = item.accent AND item.slot_key IN ('word.pronunciation.us', 'word.pronunciation.uk');

UPDATE tts_import_items AS item SET phonetic = r.phonetic, reading_key = r.reading_key
FROM pronunciation_reading_backfill r
WHERE r.word_id = coalesce(item.word_id, (SELECT word_id FROM word_revisions WHERE id = item.word_revision_id))
  AND item.slot_instance_key = CASE r.accent WHEN 'american' THEN 'word.pronunciation.us' ELSE 'word.pronunciation.uk' END;

DROP FUNCTION pg_temp.pronunciation_reading_key(text);

-- section: constraints
ALTER TABLE "tts_bulk_export_items" DROP CONSTRAINT "tts_bulk_export_items_audio_file_shape";
ALTER TABLE "tts_bulk_export_jobs" DROP CONSTRAINT "tts_bulk_export_jobs_schema_version";
DROP INDEX "tts_job_items_job_word_accent_idx";
DROP INDEX "tts_job_items_active_word_source_idx";
DROP INDEX "word_pronunciation_bindings_version_idx";
DROP INDEX "word_pronunciation_bindings_current_idx";
CREATE UNIQUE INDEX "tts_job_items_job_word_accent_idx" ON "tts_job_items" USING btree ("tts_job_id","word_id","accent","reading_key");
CREATE UNIQUE INDEX "tts_job_items_active_word_source_idx" ON "tts_job_items" USING btree ("word_id","accent","reading_key","source_text_hash") WHERE "tts_job_items"."word_id" is not null and "tts_job_items"."status" in ('pending', 'running');
CREATE UNIQUE INDEX "word_pronunciation_bindings_version_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent","reading_key","binding_version");
CREATE UNIQUE INDEX "word_pronunciation_bindings_current_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent","reading_key") WHERE "word_pronunciation_bindings"."status" in ('active', 'stale');
ALTER TABLE "tts_bulk_export_items" ADD CONSTRAINT "tts_bulk_export_items_audio_file_shape" CHECK ("tts_bulk_export_items"."audio_file" ~ '^audio/[a-z0-9]+(-[a-z0-9]+)*/(pron/(us|uk)(-[a-f0-9]{64})?|v[1-9][0-9]*(-[1-9][0-9]*)?/(pron/(us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\.mp3$');
ALTER TABLE "tts_bulk_export_jobs" ADD CONSTRAINT "tts_bulk_export_jobs_schema_version" CHECK ("tts_bulk_export_jobs"."schema_version" in ('tts-export-package.v2', 'tts-export-package.v3', 'tts-export-package.v4'));

COMMIT;
