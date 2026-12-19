CREATE TABLE "content_question_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"session_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"question_key" text NOT NULL,
	"category" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'open' NOT NULL,
	"disposed_by_admin_user_id" text,
	"disposed_at" timestamp with time zone,
	"disposition_note" text,
	"business_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_question_reports_category_check" CHECK ("content_question_reports"."category" in ('answer_wrong', 'question_problem', 'explanation_unclear', 'translation_wrong', 'audio_problem', 'other')),
	CONSTRAINT "content_question_reports_note_check" CHECK ("content_question_reports"."note" is null or (char_length("content_question_reports"."note") between 1 and 200)),
	CONSTRAINT "content_question_reports_disposition_note_check" CHECK ("content_question_reports"."disposition_note" is null or (char_length("content_question_reports"."disposition_note") between 1 and 200)),
	CONSTRAINT "content_question_reports_status_shape" CHECK (("content_question_reports"."status" = 'open' and "content_question_reports"."disposed_at" is null and "content_question_reports"."disposed_by_admin_user_id" is null and "content_question_reports"."disposition_note" is null)
        or ("content_question_reports"."status" in ('confirmed', 'dismissed') and "content_question_reports"."disposed_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "content_question_reports" ADD CONSTRAINT "content_question_reports_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_question_reports" ADD CONSTRAINT "content_question_reports_session_id_learning_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_training_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_question_reports" ADD CONSTRAINT "content_question_reports_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_question_reports" ADD CONSTRAINT "content_question_reports_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_question_reports" ADD CONSTRAINT "content_question_reports_disposed_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("disposed_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_question_reports_open_account_question_idx" ON "content_question_reports" USING btree ("account_id","word_revision_id","question_key") WHERE "content_question_reports"."status" = 'open' and "content_question_reports"."account_id" is not null;--> statement-breakpoint
CREATE INDEX "content_question_reports_account_date_idx" ON "content_question_reports" USING btree ("account_id","business_date");--> statement-breakpoint
CREATE INDEX "content_question_reports_revision_question_idx" ON "content_question_reports" USING btree ("word_revision_id","question_key","status");--> statement-breakpoint
CREATE INDEX "content_question_reports_status_created_idx" ON "content_question_reports" USING btree ("status","created_at");