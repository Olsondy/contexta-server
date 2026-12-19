-- In-place upgrade for a database that applied the old 0003_generation and 0005_tts baselines
-- but none of the temporary 0017–0019 migrations (ADR 0045, 2026-12-17 supplement).
-- Run once as the environment's migrator. The migration ledger is not changed.
BEGIN;

-- section: structure
CREATE TABLE "word_pronunciation_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_id" uuid NOT NULL,
	"accent" text NOT NULL,
	"source_text_hash" text NOT NULL,
	"binding_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"audio_asset_id" uuid NOT NULL,
	"bound_by_tts_job_item_id" uuid,
	"bound_by_tts_import_item_id" uuid,
	"backfilled_from_revision_binding_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_pronunciation_bindings_accent" CHECK ("word_pronunciation_bindings"."accent" in ('american', 'british')),
	CONSTRAINT "word_pronunciation_bindings_hash_shape" CHECK ("word_pronunciation_bindings"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "word_pronunciation_bindings_version_positive" CHECK ("word_pronunciation_bindings"."binding_version" > 0),
	CONSTRAINT "word_pronunciation_bindings_status" CHECK ("word_pronunciation_bindings"."status" in ('active', 'stale', 'superseded')),
	CONSTRAINT "word_pronunciation_bindings_single_source" CHECK (num_nonnulls("word_pronunciation_bindings"."bound_by_tts_job_item_id", "word_pronunciation_bindings"."bound_by_tts_import_item_id", "word_pronunciation_bindings"."backfilled_from_revision_binding_id") = 1)
);
ALTER TABLE "tts_bulk_export_items" DROP CONSTRAINT "tts_bulk_export_items_audio_file_shape";
ALTER TABLE "tts_bulk_export_jobs" DROP CONSTRAINT "tts_bulk_export_jobs_schema_version";
ALTER TABLE "tts_job_items" ALTER COLUMN "word_revision_id" DROP NOT NULL;
ALTER TABLE "tts_voice_versions" ALTER COLUMN "accent" DROP NOT NULL;
ALTER TABLE "generation_batches" ADD COLUMN "audio_selection" jsonb;
ALTER TABLE "tts_import_items" ADD COLUMN "word_id" uuid;
ALTER TABLE "tts_job_items" ADD COLUMN "word_id" uuid;
ALTER TABLE "tts_job_items" ADD COLUMN "voice_version_id" uuid;
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_bound_by_tts_job_item_id_tts_job_items_id_fk" FOREIGN KEY ("bound_by_tts_job_item_id") REFERENCES "public"."tts_job_items"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_bound_by_tts_import_item_id_tts_import_items_id_fk" FOREIGN KEY ("bound_by_tts_import_item_id") REFERENCES "public"."tts_import_items"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_backfilled_from_revision_binding_id_revision_audio_bindings_id_fk" FOREIGN KEY ("backfilled_from_revision_binding_id") REFERENCES "public"."revision_audio_bindings"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "word_pronunciation_bindings_version_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent","binding_version");
CREATE UNIQUE INDEX "word_pronunciation_bindings_current_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent") WHERE "word_pronunciation_bindings"."status" in ('active', 'stale');
CREATE INDEX "word_pronunciation_bindings_asset_idx" ON "word_pronunciation_bindings" USING btree ("audio_asset_id");
ALTER TABLE "tts_import_items" ADD CONSTRAINT "tts_import_items_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_voice_version_id_tts_voice_versions_id_fk" FOREIGN KEY ("voice_version_id") REFERENCES "public"."tts_voice_versions"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "tts_job_items_job_word_accent_idx" ON "tts_job_items" USING btree ("tts_job_id","word_id","accent");
CREATE UNIQUE INDEX "tts_job_items_active_word_source_idx" ON "tts_job_items" USING btree ("word_id","accent","source_text_hash") WHERE "tts_job_items"."word_id" is not null and "tts_job_items"."status" in ('pending', 'running');
ALTER TABLE "tts_bulk_export_items" ADD CONSTRAINT "tts_bulk_export_items_audio_file_shape" CHECK ("tts_bulk_export_items"."audio_file" ~ '^audio/[a-z0-9]+(-[a-z0-9]+)*/(pron/(us|uk)|v[1-9][0-9]*(-[1-9][0-9]*)?/(pron/(us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\.mp3$');
ALTER TABLE "tts_bulk_export_jobs" ADD CONSTRAINT "tts_bulk_export_jobs_schema_version" CHECK ("tts_bulk_export_jobs"."schema_version" in ('tts-export-package.v2', 'tts-export-package.v3'));
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_target" CHECK (("tts_job_items"."word_id" is null and "tts_job_items"."word_revision_id" is not null)
        or ("tts_job_items"."word_id" is not null and "tts_job_items"."word_revision_id" is null
          and (("tts_job_items"."slot_key" = 'word.pronunciation.us' and "tts_job_items"."accent" = 'american')
            or ("tts_job_items"."slot_key" = 'word.pronunciation.uk' and "tts_job_items"."accent" = 'british'))));

-- section: pronunciation-backfill
INSERT INTO "word_pronunciation_bindings"
  ("word_id", "accent", "source_text_hash", "audio_asset_id", "backfilled_from_revision_binding_id")
SELECT DISTINCT ON (r.word_id, b.slot_key)
  r.word_id,
  CASE b.slot_key WHEN 'word.pronunciation.us' THEN 'american' ELSE 'british' END,
  b.source_text_hash, b.audio_asset_id, b.id
FROM "revision_audio_bindings" b
JOIN "word_revisions" r ON r.id = b.word_revision_id
JOIN "words" w ON w.id = r.word_id
WHERE b.slot_key IN ('word.pronunciation.us', 'word.pronunciation.uk')
  AND b.status = 'active'
  AND b.source_text_hash = encode(sha256(convert_to(to_json(w.lemma)::text, 'UTF8')), 'hex')
ORDER BY r.word_id, b.slot_key, b.created_at DESC, b.id DESC;

-- section: accent-voices
INSERT INTO "system_parameter_overrides" ("key", "value")
SELECT 'audio.accent_voices', jsonb_build_object(
  'american', defaults.accent_voices -> 'american',
  'british', defaults.accent_voices -> 'british'
)
FROM (
  SELECT jsonb_object_agg(d.accent, jsonb_build_object(
    'providerCode', d.provider_code, 'voiceCode', d.voice_code
  )) AS accent_voices
  FROM "tts_default_voices" d
  JOIN "tts_provider_versions" p ON p.code = d.provider_code
  WHERE p.status = 'active' AND p.archived_at IS NULL
) defaults
WHERE defaults.accent_voices IS NOT NULL
ON CONFLICT ("key") DO NOTHING;

COMMIT;
