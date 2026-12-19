-- ADR 0095: prelaunch local upgrade, without changing the migration ledger.
-- The operator confirmed on 2026-11-14 that all existing Words came from Agent generation.
-- The temporary default classifies only pre-existing rows when the column is first added.
-- Subsequent inserts default to manual; repeating this upgrade never relabels existing rows.
BEGIN;
SET LOCAL search_path = "public";
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SELECT pg_advisory_xact_lock(hashtext('contexta:word-registration-upgrade'));

ALTER TABLE "words"
  ADD COLUMN IF NOT EXISTS "registration_method" text DEFAULT 'agent' NOT NULL;
ALTER TABLE "words" ALTER COLUMN "registration_method" SET DEFAULT 'manual';

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.words'::regclass
      AND conname = 'words_registration_method_check'
  ) THEN
    ALTER TABLE "words" ADD CONSTRAINT "words_registration_method_check"
      CHECK ("words"."registration_method" in ('manual', 'agent'));
  END IF;
END $$;
COMMIT;
