CREATE TABLE "word_learning_priorities" (
	"word_id" uuid NOT NULL,
	"purpose_id" uuid NOT NULL,
	"theme_id" uuid NOT NULL,
	"level" text NOT NULL,
	"reason_zh" text NOT NULL,
	"basis" text NOT NULL,
	"assessment_id" uuid NOT NULL,
	"updated_by_admin_user_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "word_learning_priorities_word_id_purpose_id_theme_id_pk" PRIMARY KEY("word_id","purpose_id","theme_id"),
	CONSTRAINT "word_learning_priorities_level_check" CHECK ("word_learning_priorities"."level" in ('high', 'medium', 'low'))
);
--> statement-breakpoint
CREATE TABLE "word_learning_priority_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_id" uuid NOT NULL,
	"purpose_id" uuid NOT NULL,
	"theme_id" uuid NOT NULL,
	"level" text,
	"reason_zh" text,
	"basis" text,
	"reference" jsonb,
	"actor_admin_user_id" text NOT NULL,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_learning_priority_assessments_shape" CHECK (("word_learning_priority_assessments"."level" is null and "word_learning_priority_assessments"."reason_zh" is null and "word_learning_priority_assessments"."basis" is null and "word_learning_priority_assessments"."reference" is null)
        or ("word_learning_priority_assessments"."level" in ('high', 'medium', 'low')
          and char_length("word_learning_priority_assessments"."reason_zh") between 1 and 200
          and "word_learning_priority_assessments"."basis" in ('editorial', 'wordlist_reference')
          and ("word_learning_priority_assessments"."basis" = 'editorial') = ("word_learning_priority_assessments"."reference" is null)))
);
--> statement-breakpoint
ALTER TABLE "word_learning_priorities" ADD CONSTRAINT "word_learning_priorities_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priorities" ADD CONSTRAINT "word_learning_priorities_purpose_id_learning_purposes_id_fk" FOREIGN KEY ("purpose_id") REFERENCES "public"."learning_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priorities" ADD CONSTRAINT "word_learning_priorities_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priorities" ADD CONSTRAINT "word_learning_priorities_assessment_id_word_learning_priority_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."word_learning_priority_assessments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priorities" ADD CONSTRAINT "word_learning_priorities_updated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("updated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priority_assessments" ADD CONSTRAINT "word_learning_priority_assessments_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priority_assessments" ADD CONSTRAINT "word_learning_priority_assessments_purpose_id_learning_purposes_id_fk" FOREIGN KEY ("purpose_id") REFERENCES "public"."learning_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priority_assessments" ADD CONSTRAINT "word_learning_priority_assessments_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_learning_priority_assessments" ADD CONSTRAINT "word_learning_priority_assessments_actor_admin_user_id_admin_users_id_fk" FOREIGN KEY ("actor_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "word_learning_priorities_assessment_idx" ON "word_learning_priorities" USING btree ("assessment_id");--> statement-breakpoint
CREATE INDEX "word_learning_priorities_scope_level_idx" ON "word_learning_priorities" USING btree ("purpose_id","theme_id","level");--> statement-breakpoint
CREATE INDEX "word_learning_priority_assessments_scope_idx" ON "word_learning_priority_assessments" USING btree ("word_id","purpose_id","theme_id","created_at");--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learning_priority_assessment_mutation"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'learning priority assessments are append-only'
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learning_priority_assessment_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "word_learning_priority_assessments_prevent_mutation"
BEFORE UPDATE OR DELETE ON "public"."word_learning_priority_assessments"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_priority_assessment_mutation"();
