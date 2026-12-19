-- ADR 0085 / issue #97: existing prelaunch databases only. Run as their migrator.

-- Empty databases use drizzle/0005_tts.sql. This script does not change the migration ledger.

BEGIN;

SELECT pg_advisory_xact_lock(hashtext('contexta:speech-presets-upgrade'));

SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS "tts_reference_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"storage_backend" text NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"mime_type" text NOT NULL,
	"file_name" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_reference_assets_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "tts_reference_assets_size" CHECK ("tts_reference_assets"."byte_size" > 0 and "tts_reference_assets"."byte_size" <= 7340032),
	CONSTRAINT "tts_reference_assets_mime" CHECK ("tts_reference_assets"."mime_type" in ('audio/wav', 'audio/mpeg')),
	CONSTRAINT "tts_reference_assets_duration" CHECK ("tts_reference_assets"."duration_ms" > 0 and "tts_reference_assets"."duration_ms" <= 60000),
	CONSTRAINT "tts_reference_assets_sha256" CHECK ("tts_reference_assets"."sha256" ~ '^[a-f0-9]{64}$')
);

CREATE TABLE IF NOT EXISTS "tts_voice_preparations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"reference_asset_id" uuid NOT NULL,
	"target_model" text NOT NULL,
	"prefix" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"supplier_voice_id" text,
	"error_code" text,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_voice_preparations_state" CHECK ("tts_voice_preparations"."state" in ('pending', 'submitting', 'preparing', 'ready', 'failed', 'unknown')),
	CONSTRAINT "tts_voice_preparations_identity" CHECK ("tts_voice_preparations"."state" not in ('preparing', 'ready') or "tts_voice_preparations"."supplier_voice_id" is not null)
);

ALTER TABLE "tts_provider_versions" ADD COLUMN IF NOT EXISTS "remark" text;

ALTER TABLE "tts_voice_versions" ADD COLUMN IF NOT EXISTS "mode" text DEFAULT 'direct' NOT NULL;

ALTER TABLE "tts_voice_versions" ADD COLUMN IF NOT EXISTS "synthesis_model" text;

ALTER TABLE "tts_voice_versions" ADD COLUMN IF NOT EXISTS "reference_asset_id" uuid;

ALTER TABLE "tts_voice_versions" ADD COLUMN IF NOT EXISTS "preparation_id" uuid;

-- TTS does not expose a draft lifecycle. New and existing service/voice versions
-- start disabled and become enabled only through the explicit activation action.
ALTER TABLE "tts_provider_versions" ALTER COLUMN "status" SET DEFAULT 'inactive';
ALTER TABLE "tts_voice_versions" ALTER COLUMN "status" SET DEFAULT 'inactive';
UPDATE "tts_provider_versions" SET "status" = 'inactive' WHERE "status" = 'draft';
UPDATE "tts_voice_versions" SET "status" = 'inactive' WHERE "status" = 'draft';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_reference_assets'::regclass AND conname = 'tts_reference_assets_created_by_admin_user_id_admin_users_id_fk') THEN
    ALTER TABLE "tts_reference_assets" ADD CONSTRAINT "tts_reference_assets_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_preparations'::regclass AND conname = 'tts_voice_preparations_provider_version_id_tts_provider_versions_id_fk') THEN
    ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_provider_version_id_tts_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."tts_provider_versions"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_preparations'::regclass AND conname = 'tts_voice_preparations_reference_asset_id_tts_reference_assets_id_fk') THEN
    ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_reference_asset_id_tts_reference_assets_id_fk" FOREIGN KEY ("reference_asset_id") REFERENCES "public"."tts_reference_assets"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_preparations'::regclass AND conname = 'tts_voice_preparations_created_by_admin_user_id_admin_users_id_fk') THEN
    ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "tts_voice_preparations_poll_idx" ON "tts_voice_preparations" USING btree ("state","next_attempt_at");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_versions'::regclass AND conname = 'tts_voice_versions_reference_asset_id_tts_reference_assets_id_fk') THEN
    ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_reference_asset_id_tts_reference_assets_id_fk" FOREIGN KEY ("reference_asset_id") REFERENCES "public"."tts_reference_assets"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_versions'::regclass AND conname = 'tts_voice_versions_preparation_id_tts_voice_preparations_id_fk') THEN
    ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_preparation_id_tts_voice_preparations_id_fk" FOREIGN KEY ("preparation_id") REFERENCES "public"."tts_voice_preparations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.tts_voice_versions'::regclass AND conname = 'tts_voice_versions_mode') THEN
    ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_mode" CHECK (("tts_voice_versions"."mode" = 'direct' and "tts_voice_versions"."reference_asset_id" is null and "tts_voice_versions"."preparation_id" is null) or ("tts_voice_versions"."mode" = 'reference' and "tts_voice_versions"."reference_asset_id" is not null and "tts_voice_versions"."synthesis_model" is not null));
  END IF;
END $$;

-- Keep existing connection names as remarks; brands are resolved by the code-owned adapter preset.
UPDATE tts_provider_versions
SET remark = display_name
WHERE remark IS NULL AND display_name <> CASE adapter_key
  WHEN 'contexta-tts-provider' THEN '本地语音服务'
  WHEN 'tencent-cloud-tts' THEN '腾讯云'
  WHEN 'iflytek-webapi' THEN '讯飞'
  ELSE display_name END;


-- ADR 0086 / issue #98: retain business data and ledger.
ALTER TABLE "generation_batches" DROP CONSTRAINT IF EXISTS "generation_batches_tts_execution_shape";
ALTER TABLE "tts_jobs" ALTER COLUMN "execution_snapshot" DROP NOT NULL;
ALTER TABLE "tts_provider_calls" ALTER COLUMN "supplier_voice_id" DROP NOT NULL;
ALTER TABLE "tts_jobs" ADD COLUMN IF NOT EXISTS "root_generation_run_id" uuid;
ALTER TABLE "tts_jobs" ADD COLUMN IF NOT EXISTS "resolved_generation_run_id" uuid;
ALTER TABLE "tts_jobs" ADD COLUMN IF NOT EXISTS "target_revision_id" uuid;
ALTER TABLE "tts_jobs" ADD COLUMN IF NOT EXISTS "retry_of_tts_job_id" uuid;
ALTER TABLE "tts_jobs" ADD COLUMN IF NOT EXISTS "failure_code" text;
ALTER TABLE "tts_provider_calls" ADD COLUMN IF NOT EXISTS "synthesis_model" text;
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_root_generation_run_id_generation_runs_id_fk";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_root_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("root_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_resolved_generation_run_id_generation_runs_id_fk";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_resolved_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("resolved_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_target_revision_id_word_revisions_id_fk";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_target_revision_id_word_revisions_id_fk" FOREIGN KEY ("target_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_retry_of_tts_job_id_tts_jobs_id_fk";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_retry_of_tts_job_id_tts_jobs_id_fk" FOREIGN KEY ("retry_of_tts_job_id") REFERENCES "public"."tts_jobs"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX IF NOT EXISTS "tts_jobs_root_generation_run_idx" ON "tts_jobs" USING btree ("root_generation_run_id") WHERE "tts_jobs"."root_generation_run_id" is not null;
CREATE INDEX IF NOT EXISTS "tts_jobs_retry_of_idx" ON "tts_jobs" USING btree ("retry_of_tts_job_id");
ALTER TABLE "generation_batches" DROP CONSTRAINT IF EXISTS "generation_batches_tts_execution_shape";
ALTER TABLE "generation_batches" ADD CONSTRAINT "generation_batches_tts_execution_shape" CHECK (("generation_batches"."tts_execution_snapshot" is null and "generation_batches"."tts_execution_hash" is null) or ("generation_batches"."tts_execution_snapshot" is not null and "generation_batches"."tts_execution_hash" is not null));
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_execution_required";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_execution_required" CHECK ("tts_jobs"."execution_snapshot" is not null or ("tts_jobs"."status" = 'failed' and "tts_jobs"."failure_code" is not null and "tts_jobs"."root_generation_run_id" is not null));
ALTER TABLE "tts_jobs" DROP CONSTRAINT IF EXISTS "tts_jobs_recovery_target";
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_recovery_target" CHECK (("tts_jobs"."resolved_generation_run_id" is null) = ("tts_jobs"."target_revision_id" is null));


-- Content failures no longer create or backfill audio records (ADR 0086 correction).

-- ADR 0086 / issue #98: retain business data and ledger.
ALTER TABLE "tts_provider_versions" ALTER COLUMN "status" SET DEFAULT 'inactive';
ALTER TABLE "tts_voice_versions" ALTER COLUMN "status" SET DEFAULT 'inactive';

COMMIT;
