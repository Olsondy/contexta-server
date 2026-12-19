CREATE TABLE "share_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"sharer_account_id" uuid,
	"environment" "generation_environment" NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"release_item_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"open_count" integer DEFAULT 0 NOT NULL,
	"answer_count" integer DEFAULT 0 NOT NULL,
	"correct_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_challenges_token_key" UNIQUE("token"),
	CONSTRAINT "share_challenges_token_shape" CHECK ("share_challenges"."token" ~ '^[A-Za-z0-9_-]{22}$'),
	CONSTRAINT "share_challenges_counts_shape" CHECK ("share_challenges"."open_count" >= 0 and "share_challenges"."answer_count" >= 0 and "share_challenges"."correct_count" between 0 and "share_challenges"."answer_count")
);
--> statement-breakpoint
ALTER TABLE "learner_accounts" ADD COLUMN "acquisition_share_challenge_id" uuid;--> statement-breakpoint
ALTER TABLE "share_challenges" ADD CONSTRAINT "share_challenges_sharer_account_id_learner_accounts_id_fk" FOREIGN KEY ("sharer_account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_challenges" ADD CONSTRAINT "share_challenges_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_challenges" ADD CONSTRAINT "share_challenges_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_challenges" ADD CONSTRAINT "share_challenges_release_item_id_wordbook_release_items_id_fk" FOREIGN KEY ("release_item_id") REFERENCES "public"."wordbook_release_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "share_challenges_sharer_question_idx" ON "share_challenges" USING btree ("sharer_account_id","release_item_id","question_id") WHERE "share_challenges"."sharer_account_id" is not null;--> statement-breakpoint
CREATE INDEX "share_challenges_created_idx" ON "share_challenges" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "learner_accounts" ADD CONSTRAINT "learner_accounts_acquisition_share_challenge_id_share_challenges_id_fk" FOREIGN KEY ("acquisition_share_challenge_id") REFERENCES "public"."share_challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "learner_accounts_acquisition_share_challenge_idx" ON "learner_accounts" USING btree ("acquisition_share_challenge_id") WHERE "learner_accounts"."acquisition_share_challenge_id" is not null;--> statement-breakpoint
CREATE INDEX "share_challenges_environment_question_idx" ON "share_challenges" USING btree ("environment","question_id");
