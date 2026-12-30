CREATE TABLE "content_transfer_import_details" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_transfer_import_details" ADD CONSTRAINT "content_transfer_import_details_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."content_transfer_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_import_details" ADD CONSTRAINT "content_transfer_import_details_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_one_inbound_idx" ON "content_transfer_runs" USING btree ((1)) WHERE "content_transfer_runs"."kind" in ('check', 'plan', 'import') and "content_transfer_runs"."status" in ('pending', 'running');