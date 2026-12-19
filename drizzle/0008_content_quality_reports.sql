CREATE TABLE "content_quality_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"ruleset_version" text NOT NULL,
	"grade" text NOT NULL,
	"score" integer,
	"action" text NOT NULL,
	"blocker_count" integer NOT NULL,
	"major_count" integer NOT NULL,
	"minor_count" integer NOT NULL,
	"hint_count" integer NOT NULL,
	"findings" jsonb NOT NULL,
	"statistics" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_quality_reports_grade_check" CHECK ("content_quality_reports"."grade" in ('A', 'B', 'C', 'D', 'F')),
	CONSTRAINT "content_quality_reports_counts_check" CHECK ("content_quality_reports"."blocker_count" >= 0 and "content_quality_reports"."major_count" >= 0 and "content_quality_reports"."minor_count" >= 0 and "content_quality_reports"."hint_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "content_quality_reports" ADD CONSTRAINT "content_quality_reports_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_quality_reports_revision_hash_ruleset_idx" ON "content_quality_reports" USING btree ("word_revision_id","content_hash","ruleset_version");--> statement-breakpoint
CREATE INDEX "content_quality_reports_grade_idx" ON "content_quality_reports" USING btree ("ruleset_version","grade");