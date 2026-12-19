CREATE TYPE "public"."content_source_kind" AS ENUM('manual', 'licensed', 'public_domain');--> statement-breakpoint
CREATE TYPE "public"."part_of_speech" AS ENUM('noun', 'verb', 'adjective', 'adverb', 'preposition', 'conjunction', 'pronoun', 'interjection', 'other');--> statement-breakpoint
CREATE TYPE "public"."question_focus" AS ENUM('reading_comprehension', 'vocabulary_in_context');--> statement-breakpoint
CREATE TYPE "public"."question_type" AS ENUM('single_choice', 'true_false');--> statement-breakpoint
CREATE TYPE "public"."release_revocation_reason" AS ENUM('copyright', 'safety', 'compliance', 'content_integrity');--> statement-breakpoint
CREATE TYPE "public"."revision_context_kind" AS ENUM('anchor_reading', 'transfer', 'question');--> statement-breakpoint
CREATE TYPE "public"."revision_status" AS ENUM('draft', 'in_review', 'approved');--> statement-breakpoint
CREATE TYPE "public"."wordbook_release_status" AS ENUM('draft', 'active', 'inactive');--> statement-breakpoint
CREATE TABLE "content_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "content_source_kind" NOT NULL,
	"reference_url" text,
	"license_note" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "question_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"question_revision_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"option_key" text,
	"text" text NOT NULL,
	"translation_zh" text,
	"is_correct" boolean DEFAULT false NOT NULL,
	"analysis_role" text,
	"analysis_zh" text,
	CONSTRAINT "question_options_positive_position" CHECK ("question_options"."position" > 0)
);
--> statement-breakpoint
CREATE TABLE "question_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"question_key" text,
	"position" integer,
	"type" "question_type" DEFAULT 'single_choice' NOT NULL,
	"focus" "question_focus",
	"context_id" uuid,
	"context_ref" text,
	"status" "revision_status" DEFAULT 'draft' NOT NULL,
	"prompt" text NOT NULL,
	"prompt_zh" text,
	"explanation" text NOT NULL,
	"answer_key" text,
	"answer_boolean" boolean,
	"explanation_answer_key" text,
	"explanation_answer_boolean" boolean,
	"evidence_quote" text,
	"evidence_explanation_zh" text,
	"sense_key" text,
	"learning_support" jsonb,
	"distractor_comparison" jsonb,
	"created_by_admin_user_id" text NOT NULL,
	"submitted_by_admin_user_id" text,
	"submitted_at" timestamp with time zone,
	"approved_by_admin_user_id" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_revisions_positive_revision_number" CHECK ("question_revisions"."revision_number" > 0),
	CONSTRAINT "question_revisions_positive_position" CHECK ("question_revisions"."position" is null or "question_revisions"."position" > 0),
	CONSTRAINT "question_revisions_answer_shape" CHECK ("question_revisions"."question_key" is null or (
        ("question_revisions"."type" = 'single_choice' and "question_revisions"."answer_key" is not null and "question_revisions"."answer_boolean" is null and "question_revisions"."explanation_answer_key" = "question_revisions"."answer_key")
        or
        ("question_revisions"."type" = 'true_false' and "question_revisions"."answer_key" is null and "question_revisions"."answer_boolean" is not null and "question_revisions"."explanation_answer_boolean" = "question_revisions"."answer_boolean")
      ))
);
--> statement-breakpoint
CREATE TABLE "release_activation_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" text NOT NULL,
	"release_id" uuid NOT NULL,
	"expected_active_release_id" uuid,
	"resulting_active_release_id" uuid NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_revocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"release_id" uuid NOT NULL,
	"reason_category" "release_revocation_reason" NOT NULL,
	"explanation" text NOT NULL,
	"confirmed_wordbook_name" text NOT NULL,
	"revoked_by_admin_user_id" text NOT NULL,
	"revoked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revision_content_modules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"module_key" text NOT NULL,
	"module_type" text NOT NULL,
	"schema_version" text NOT NULL,
	"position" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revision_content_modules_positive_position" CHECK ("revision_content_modules"."position" > 0),
	CONSTRAINT "revision_content_modules_key_not_blank" CHECK (length(trim("revision_content_modules"."module_key")) > 0),
	CONSTRAINT "revision_content_modules_type_not_blank" CHECK (length(trim("revision_content_modules"."module_type")) > 0),
	CONSTRAINT "revision_content_modules_version_not_blank" CHECK (length(trim("revision_content_modules"."schema_version")) > 0)
);
--> statement-breakpoint
CREATE TABLE "learning_purposes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "word_examples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_sense_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"sentence" text NOT NULL,
	"translation_zh" text NOT NULL,
	"target_text" text,
	CONSTRAINT "word_examples_positive_position" CHECK ("word_examples"."position" > 0)
);
--> statement-breakpoint
CREATE TABLE "word_revision_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"context_key" text NOT NULL,
	"kind" "revision_context_kind" NOT NULL,
	"position" integer NOT NULL,
	"title" text,
	"title_zh" text,
	"paragraphs" jsonb,
	"text" text,
	"translation_zh" text NOT NULL,
	"word_count" integer,
	"target_occurrences" jsonb,
	"sense_key" text,
	"target_text" text,
	"originality_statement" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_revision_contexts_positive_position" CHECK ("word_revision_contexts"."position" > 0),
	CONSTRAINT "word_revision_contexts_shape" CHECK ((
        "word_revision_contexts"."kind" = 'anchor_reading'
        and "word_revision_contexts"."title" is not null
        and "word_revision_contexts"."paragraphs" is not null
        and "word_revision_contexts"."word_count" > 0
        and "word_revision_contexts"."target_occurrences" is not null
        and "word_revision_contexts"."originality_statement" is not null
      ) or (
        "word_revision_contexts"."kind" = 'transfer'
        and "word_revision_contexts"."text" is not null
        and "word_revision_contexts"."sense_key" is not null
        and "word_revision_contexts"."target_text" is not null
      ) or (
        "word_revision_contexts"."kind" = 'question'
        and "word_revision_contexts"."text" is not null
        and "word_revision_contexts"."target_text" is not null
      ))
);
--> statement-breakpoint
CREATE TABLE "word_revision_generated_contents" (
	"word_revision_id" uuid PRIMARY KEY NOT NULL,
	"pronunciation_text" jsonb NOT NULL,
	"related_words" jsonb NOT NULL,
	"originality_statement" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "word_revisions" (
	"creation_method" text DEFAULT 'manual' NOT NULL,
	"theme_scope_revision_id" uuid NOT NULL,
	"theme_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_id" uuid NOT NULL,
	"purpose_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"status" "revision_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"created_by_admin_user_id" text NOT NULL,
	"submitted_by_admin_user_id" text,
	"submitted_at" timestamp with time zone,
	"approved_by_admin_user_id" text,
	"approved_at" timestamp with time zone,
	"generation_run_id" uuid,
	"approved_generation_scheme_id" uuid,
	"content_standard_key" text,
	"content_standard_version" text,
	"content_hash" text,
	"source_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_revisions_positive_revision_number" CHECK ("word_revisions"."revision_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "word_senses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"sense_key" text,
	"position" integer NOT NULL,
	"part_of_speech" "part_of_speech" NOT NULL,
	"definition_zh" text NOT NULL,
	"definition_en" text,
	"usage_note" text,
	CONSTRAINT "word_senses_positive_position" CHECK ("word_senses"."position" > 0)
);
--> statement-breakpoint
CREATE TABLE "wordbook_release_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"release_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"snapshot_schema_version" text,
	"snapshot_hash" text,
	"content_snapshot" jsonb,
	"frozen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wordbook_release_items_positive_position" CHECK ("wordbook_release_items"."position" > 0),
	CONSTRAINT "wordbook_release_items_snapshot_shape" CHECK (("wordbook_release_items"."content_snapshot" is null and "wordbook_release_items"."snapshot_schema_version" is null and "wordbook_release_items"."snapshot_hash" is null and "wordbook_release_items"."frozen_at" is null) or ("wordbook_release_items"."content_snapshot" is not null and "wordbook_release_items"."snapshot_schema_version" in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and "wordbook_release_items"."snapshot_hash" is not null and "wordbook_release_items"."frozen_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "wordbook_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"environment" "generation_environment" NOT NULL,
	"version" integer NOT NULL,
	"status" "wordbook_release_status" DEFAULT 'draft' NOT NULL,
	"release_notes" text,
	"discarded_at" timestamp with time zone,
	"discard_reason" text,
	"activated_at" timestamp with time zone,
	"deactivated_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"activated_by_admin_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wordbook_releases_positive_version" CHECK ("wordbook_releases"."version" > 0),
	CONSTRAINT "wordbook_releases_discard_shape" CHECK (("wordbook_releases"."discarded_at" is null and "wordbook_releases"."discard_reason" is null) or ("wordbook_releases"."status" = 'draft' and "wordbook_releases"."discarded_at" is not null and length(trim("wordbook_releases"."discard_reason")) > 0))
);
--> statement-breakpoint
CREATE TABLE "wordbook_words" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wordbook_words_positive_position" CHECK ("wordbook_words"."position" > 0)
);
--> statement-breakpoint
CREATE TABLE "wordbooks" (
	"theme_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"title_en" text,
	"purpose_id" uuid NOT NULL,
	"description" text,
	"cover_preset_key" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "words" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lemma" text NOT NULL,
	"normalized_lemma" text NOT NULL,
	"registration_method" text DEFAULT 'manual' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "words_registration_method_check" CHECK ("words"."registration_method" in ('manual', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "content_sources" ADD CONSTRAINT "content_sources_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_options" ADD CONSTRAINT "question_options_question_revision_id_question_revisions_id_fk" FOREIGN KEY ("question_revision_id") REFERENCES "public"."question_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_revisions" ADD CONSTRAINT "question_revisions_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_revisions" ADD CONSTRAINT "question_revisions_context_id_word_revision_contexts_id_fk" FOREIGN KEY ("context_id") REFERENCES "public"."word_revision_contexts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_revisions" ADD CONSTRAINT "question_revisions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_revisions" ADD CONSTRAINT "question_revisions_submitted_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("submitted_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_revisions" ADD CONSTRAINT "question_revisions_approved_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("approved_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_activation_commands" ADD CONSTRAINT "release_activation_commands_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_activation_commands" ADD CONSTRAINT "release_activation_commands_resulting_active_release_id_wordbook_releases_id_fk" FOREIGN KEY ("resulting_active_release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_activation_commands" ADD CONSTRAINT "release_activation_commands_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_revocations" ADD CONSTRAINT "release_revocations_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_revocations" ADD CONSTRAINT "release_revocations_revoked_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("revoked_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_content_modules" ADD CONSTRAINT "revision_content_modules_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_examples" ADD CONSTRAINT "word_examples_word_sense_id_word_senses_id_fk" FOREIGN KEY ("word_sense_id") REFERENCES "public"."word_senses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revision_contexts" ADD CONSTRAINT "word_revision_contexts_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revision_generated_contents" ADD CONSTRAINT "word_revision_generated_contents_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_purpose_id_learning_purposes_id_fk" FOREIGN KEY ("purpose_id") REFERENCES "public"."learning_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_submitted_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("submitted_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_approved_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("approved_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_senses" ADD CONSTRAINT "word_senses_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_release_items" ADD CONSTRAINT "wordbook_release_items_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_release_items" ADD CONSTRAINT "wordbook_release_items_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_release_items" ADD CONSTRAINT "wordbook_release_items_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_releases" ADD CONSTRAINT "wordbook_releases_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_releases" ADD CONSTRAINT "wordbook_releases_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_releases" ADD CONSTRAINT "wordbook_releases_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_words" ADD CONSTRAINT "wordbook_words_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_words" ADD CONSTRAINT "wordbook_words_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_words" ADD CONSTRAINT "wordbook_words_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbooks" ADD CONSTRAINT "wordbooks_purpose_id_learning_purposes_id_fk" FOREIGN KEY ("purpose_id") REFERENCES "public"."learning_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbooks" ADD CONSTRAINT "wordbooks_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
--> statement-breakpoint
ALTER TABLE "words" ADD CONSTRAINT "words_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_sources_name_idx" ON "content_sources" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "question_options_question_position_idx" ON "question_options" USING btree ("question_revision_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "question_options_question_key_idx" ON "question_options" USING btree ("question_revision_id","option_key") WHERE "question_options"."option_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "question_revisions_word_revision_idx" ON "question_revisions" USING btree ("word_revision_id","revision_number");--> statement-breakpoint
CREATE UNIQUE INDEX "question_revisions_word_question_key_idx" ON "question_revisions" USING btree ("word_revision_id","question_key") WHERE "question_revisions"."question_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "question_revisions_word_position_idx" ON "question_revisions" USING btree ("word_revision_id","position") WHERE "question_revisions"."position" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "question_revisions_context_idx" ON "question_revisions" USING btree ("context_id") WHERE "question_revisions"."context_id" is not null and "question_revisions"."prompt_zh" is not null;--> statement-breakpoint
CREATE INDEX "question_revisions_status_created_idx" ON "question_revisions" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "release_activation_commands_idempotency_idx" ON "release_activation_commands" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "release_revocations_release_idx" ON "release_revocations" USING btree ("release_id");--> statement-breakpoint
CREATE UNIQUE INDEX "revision_content_modules_revision_key_idx" ON "revision_content_modules" USING btree ("word_revision_id","module_key");--> statement-breakpoint
CREATE UNIQUE INDEX "revision_content_modules_revision_position_idx" ON "revision_content_modules" USING btree ("word_revision_id","position");--> statement-breakpoint
CREATE INDEX "revision_content_modules_type_version_idx" ON "revision_content_modules" USING btree ("module_type","schema_version");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_purposes_code_idx" ON "learning_purposes" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_purposes_normalized_name_idx" ON "learning_purposes" USING btree ("normalized_name");--> statement-breakpoint
CREATE UNIQUE INDEX "word_examples_sense_position_idx" ON "word_examples" USING btree ("word_sense_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "word_revision_contexts_revision_key_idx" ON "word_revision_contexts" USING btree ("word_revision_id","context_key");--> statement-breakpoint
CREATE UNIQUE INDEX "word_revision_contexts_revision_position_idx" ON "word_revision_contexts" USING btree ("word_revision_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "word_revisions_word_revision_idx" ON "word_revisions" USING btree ("word_id","revision_number");--> statement-breakpoint
CREATE UNIQUE INDEX "word_revisions_generation_run_idx" ON "word_revisions" USING btree ("generation_run_id");--> statement-breakpoint
CREATE INDEX "word_revisions_status_created_idx" ON "word_revisions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "word_senses_public_id_idx" ON "word_senses" USING btree ("public_id");--> statement-breakpoint
CREATE UNIQUE INDEX "word_senses_revision_position_idx" ON "word_senses" USING btree ("word_revision_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "word_senses_revision_key_idx" ON "word_senses" USING btree ("word_revision_id","sense_key") WHERE "word_senses"."sense_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_release_items_release_word_idx" ON "wordbook_release_items" USING btree ("release_id","word_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_release_items_release_position_idx" ON "wordbook_release_items" USING btree ("release_id","position");--> statement-breakpoint
CREATE INDEX "wordbook_release_items_revision_idx" ON "wordbook_release_items" USING btree ("word_revision_id");--> statement-breakpoint
CREATE INDEX "wordbook_release_items_snapshot_gin_idx" ON "wordbook_release_items" USING gin ("content_snapshot");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_releases_book_environment_version_idx" ON "wordbook_releases" USING btree ("wordbook_id","environment","version");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_releases_open_draft_idx" ON "wordbook_releases" USING btree ("wordbook_id","environment") WHERE "wordbook_releases"."status" = 'draft' and "wordbook_releases"."discarded_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_releases_active_idx" ON "wordbook_releases" USING btree ("wordbook_id","environment") WHERE "wordbook_releases"."status" = 'active';--> statement-breakpoint
CREATE INDEX "wordbook_releases_book_environment_idx" ON "wordbook_releases" USING btree ("wordbook_id","environment");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_words_book_word_idx" ON "wordbook_words" USING btree ("wordbook_id","word_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_words_book_position_idx" ON "wordbook_words" USING btree ("wordbook_id","position");--> statement-breakpoint
CREATE INDEX "wordbook_words_word_idx" ON "wordbook_words" USING btree ("word_id");--> statement-breakpoint
CREATE INDEX "wordbook_words_book_archived_position_idx" ON "wordbook_words" USING btree ("wordbook_id","archived_at","position");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbooks_code_idx" ON "wordbooks" USING btree ("code");--> statement-breakpoint
CREATE INDEX "wordbooks_purpose_archived_idx" ON "wordbooks" USING btree ("purpose_id","archived_at");--> statement-breakpoint
CREATE UNIQUE INDEX "words_normalized_lemma_idx" ON "words" USING btree ("normalized_lemma");--> statement-breakpoint
--> statement-breakpoint
CREATE TABLE "content_theme_scope_revisions" (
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
--> statement-breakpoint
CREATE TABLE "content_themes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "content_theme_scopes_theme_number_idx" ON "content_theme_scope_revisions" USING btree ("theme_id","revision_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "content_theme_scopes_theme_id_idx" ON "content_theme_scope_revisions" USING btree ("theme_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "content_themes_normalized_name_idx" ON "content_themes" USING btree ("normalized_name");
--> statement-breakpoint
CREATE INDEX "word_revisions_content_scope_idx" ON "word_revisions" USING btree ("word_id","purpose_id","theme_id","revision_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "wordbooks_id_purpose_theme_idx" ON "wordbooks" USING btree ("id","purpose_id","theme_id");
--> statement-breakpoint
CREATE INDEX "wordbooks_purpose_theme_idx" ON "wordbooks" USING btree ("purpose_id","theme_id");
--> statement-breakpoint
ALTER TABLE "content_theme_scope_revisions" ADD CONSTRAINT "content_theme_scope_revisions_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "content_theme_scope_revisions" ADD CONSTRAINT "content_theme_scope_revisions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "content_themes" ADD CONSTRAINT "content_themes_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_theme_scope_fk" FOREIGN KEY ("theme_id","theme_scope_revision_id") REFERENCES "public"."content_theme_scope_revisions"("theme_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "wordbooks" ADD CONSTRAINT "wordbooks_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "word_revisions" ADD CONSTRAINT "word_revisions_creation_method_check" CHECK ("word_revisions"."creation_method" in ('manual', 'agent', 'import'));
--> statement-breakpoint
CREATE FUNCTION "public"."protect_content_theme_identity"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'content_theme_scope_revisions' THEN
    RAISE EXCEPTION 'theme scope revisions are append-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."protect_content_theme_identity"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "content_theme_scope_revisions_immutable"
BEFORE UPDATE OR DELETE ON "public"."content_theme_scope_revisions"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_theme_identity"();
--> statement-breakpoint
CREATE FUNCTION "public"."protect_content_scope_binding"()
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."protect_content_scope_binding"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "wordbooks_scope_immutable" BEFORE UPDATE ON "public"."wordbooks"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_scope_binding"();
--> statement-breakpoint
CREATE TRIGGER "word_revisions_scope_immutable" BEFORE UPDATE ON "public"."word_revisions"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_content_scope_binding"();
