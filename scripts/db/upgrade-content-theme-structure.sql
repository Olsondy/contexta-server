-- ADR 0091: prelaunch structure-only upgrade; no historical ownership mapping.
-- Run as migrator. Empty databases continue to use the seven drizzle baselines.
-- The migration ledger, historical source values, content and frozen releases are untouched.
BEGIN;
SET LOCAL search_path = "public";
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
SELECT pg_advisory_xact_lock(hashtext('contexta:content-theme-structure-upgrade'));

ALTER TABLE "wordbooks" ADD COLUMN IF NOT EXISTS "theme_id" uuid;
ALTER TABLE "word_revisions" ADD COLUMN IF NOT EXISTS "theme_id" uuid;
ALTER TABLE "word_revisions" ADD COLUMN IF NOT EXISTS "theme_scope_revision_id" uuid;
-- Set the default separately so existing records remain unclassified.
ALTER TABLE "word_revisions" ADD COLUMN IF NOT EXISTS "creation_method" text;
ALTER TABLE "word_revisions" ALTER COLUMN "creation_method" SET DEFAULT 'manual';
ALTER TABLE "generation_batch_purposes" ADD COLUMN IF NOT EXISTS "theme_id" uuid;
ALTER TABLE "generation_batch_purposes" ADD COLUMN IF NOT EXISTS "theme_scope_revision_id" uuid;
-- Retain historical registration metadata until the separately authorized conversion.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'words' AND column_name = 'source_id') THEN
    ALTER TABLE "words" ALTER COLUMN "source_id" DROP NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "content_theme_scope_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"theme_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"scenes" jsonb NOT NULL,
	"description" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_theme_scopes_positive_number" CHECK ("content_theme_scope_revisions"."revision_number" > 0),
	CONSTRAINT "content_theme_scopes_nonempty_scenes" CHECK (case when jsonb_typeof("content_theme_scope_revisions"."scenes") = 'array' then jsonb_array_length("content_theme_scope_revisions"."scenes") > 0 else false end)
);

CREATE TABLE IF NOT EXISTS "content_themes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "content_theme_scopes_theme_number_idx" ON "content_theme_scope_revisions" USING btree ("theme_id","revision_number");

CREATE UNIQUE INDEX IF NOT EXISTS "content_theme_scopes_theme_id_idx" ON "content_theme_scope_revisions" USING btree ("theme_id","id");

CREATE UNIQUE INDEX IF NOT EXISTS "content_themes_normalized_name_idx" ON "content_themes" USING btree ("normalized_name");

CREATE INDEX IF NOT EXISTS "word_revisions_content_scope_idx" ON "word_revisions" USING btree ("word_id","purpose_id","theme_id","revision_number");

CREATE UNIQUE INDEX IF NOT EXISTS "wordbooks_id_purpose_theme_idx" ON "wordbooks" USING btree ("id","purpose_id","theme_id");

CREATE INDEX IF NOT EXISTS "wordbooks_purpose_theme_idx" ON "wordbooks" USING btree ("purpose_id","theme_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.content_theme_scope_revisions'::regclass AND conname = 'content_theme_scope_revisions_theme_id_content_themes_id_fk') THEN
    ALTER TABLE "content_theme_scope_revisions" ADD CONSTRAINT "content_theme_scope_revisions_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.content_theme_scope_revisions'::regclass AND conname = 'content_theme_scope_revisions_created_by_admin_user_id_admin_users_id_fk') THEN
    ALTER TABLE "content_theme_scope_revisions" ADD CONSTRAINT "content_theme_scope_revisions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.content_themes'::regclass AND conname = 'content_themes_created_by_admin_user_id_admin_users_id_fk') THEN
    ALTER TABLE "content_themes" ADD CONSTRAINT "content_themes_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.word_revisions'::regclass AND conname = 'word_revisions_theme_id_content_themes_id_fk') THEN
    ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.word_revisions'::regclass AND conname = 'word_revisions_theme_scope_fk') THEN
    ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_theme_scope_fk" FOREIGN KEY ("theme_id","theme_scope_revision_id") REFERENCES "public"."content_theme_scope_revisions"("theme_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.wordbooks'::regclass AND conname = 'wordbooks_theme_id_content_themes_id_fk') THEN
    ALTER TABLE "wordbooks" ADD CONSTRAINT "wordbooks_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.word_revisions'::regclass AND conname = 'word_revisions_creation_method_check') THEN
    ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_creation_method_check" CHECK ("word_revisions"."creation_method" in ('manual', 'agent', 'import'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION "public"."protect_content_theme_identity"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'content_theme_scope_revisions' THEN
    RAISE EXCEPTION 'theme scope revisions are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."protect_content_theme_identity"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "content_theme_scope_revisions_immutable" ON "public"."content_theme_scope_revisions";
CREATE TRIGGER "content_theme_scope_revisions_immutable"
BEFORE UPDATE OR DELETE ON "public"."content_theme_scope_revisions"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_theme_identity"();

CREATE OR REPLACE FUNCTION "public"."protect_content_scope_binding"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'wordbooks' THEN
    IF (NEW.purpose_id, NEW.theme_id) IS DISTINCT FROM (OLD.purpose_id, OLD.theme_id) THEN
      RAISE EXCEPTION 'wordbook content ownership is immutable' USING ERRCODE = '55000';
    END IF;
  ELSIF (NEW.word_id, NEW.purpose_id, NEW.theme_id, NEW.theme_scope_revision_id)
    IS DISTINCT FROM (OLD.word_id, OLD.purpose_id, OLD.theme_id, OLD.theme_scope_revision_id) THEN
    RAISE EXCEPTION 'revision content ownership is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."protect_content_scope_binding"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "wordbooks_scope_immutable" ON "public"."wordbooks";
CREATE TRIGGER "wordbooks_scope_immutable" BEFORE UPDATE ON "public"."wordbooks"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_scope_binding"();

DROP TRIGGER IF EXISTS "word_revisions_scope_immutable" ON "public"."word_revisions";
CREATE TRIGGER "word_revisions_scope_immutable" BEFORE UPDATE ON "public"."word_revisions"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_scope_binding"();

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.generation_batch_purposes'::regclass AND conname = 'generation_batch_purposes_theme_id_content_themes_id_fk') THEN
    ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.generation_batch_purposes'::regclass AND conname = 'generation_batch_purposes_theme_scope_fk') THEN
    ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_theme_scope_fk" FOREIGN KEY ("theme_id","theme_scope_revision_id") REFERENCES "public"."content_theme_scope_revisions"("theme_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.generation_batch_purposes'::regclass AND conname = 'generation_batch_purposes_wordbook_scope_fk') THEN
    ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_wordbook_scope_fk" FOREIGN KEY ("wordbook_id","purpose_id","theme_id") REFERENCES "public"."wordbooks"("id","purpose_id","theme_id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION "public"."protect_generation_group_binding"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.generation_batch_id, NEW.purpose_id, NEW.wordbook_id, NEW.theme_id, NEW.theme_scope_revision_id, NEW.selection_snapshot_id)
    IS DISTINCT FROM (OLD.generation_batch_id, OLD.purpose_id, OLD.wordbook_id, OLD.theme_id, OLD.theme_scope_revision_id, OLD.selection_snapshot_id) THEN
    RAISE EXCEPTION 'generation group ownership is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION "public"."protect_generation_group_binding"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "generation_batch_purposes_scope_immutable" ON "public"."generation_batch_purposes";
CREATE TRIGGER "generation_batch_purposes_scope_immutable" BEFORE UPDATE ON "public"."generation_batch_purposes"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_generation_group_binding"();

-- Historical NULLs are allowed during manual acceptance. New inserts must use
-- the final ownership contract; unrelated edits to legacy rows remain possible.
CREATE OR REPLACE FUNCTION "public"."require_new_content_scope"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.theme_id IS NULL THEN
    RAISE EXCEPTION 'new content requires theme ownership' USING ERRCODE = '23502';
  END IF;
  IF TG_TABLE_NAME IN ('word_revisions', 'generation_batch_purposes') THEN
    IF NEW.theme_scope_revision_id IS NULL THEN
      RAISE EXCEPTION 'new content requires frozen theme scope' USING ERRCODE = '23502';
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'word_revisions' THEN
    IF NEW.creation_method IS NULL THEN
      RAISE EXCEPTION 'new content requires creation method' USING ERRCODE = '23502';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION "public"."require_new_content_scope"() FROM PUBLIC;
DROP TRIGGER IF EXISTS "wordbooks_require_new_scope" ON "public"."wordbooks";
CREATE TRIGGER "wordbooks_require_new_scope" BEFORE INSERT ON "public"."wordbooks"
FOR EACH ROW EXECUTE FUNCTION "public"."require_new_content_scope"();
DROP TRIGGER IF EXISTS "word_revisions_require_new_scope" ON "public"."word_revisions";
CREATE TRIGGER "word_revisions_require_new_scope" BEFORE INSERT ON "public"."word_revisions"
FOR EACH ROW EXECUTE FUNCTION "public"."require_new_content_scope"();
DROP TRIGGER IF EXISTS "generation_batch_purposes_require_new_scope" ON "public"."generation_batch_purposes";
CREATE TRIGGER "generation_batch_purposes_require_new_scope" BEFORE INSERT ON "public"."generation_batch_purposes"
FOR EACH ROW EXECUTE FUNCTION "public"."require_new_content_scope"();
COMMIT;
