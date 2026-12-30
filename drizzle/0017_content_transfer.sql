CREATE TABLE "content_transfer_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" uuid NOT NULL,
	"method" text NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "content_transfer_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment" text NOT NULL,
	"direction" text NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"selection" jsonb NOT NULL,
	"wordbooks" jsonb NOT NULL,
	"sha256" text,
	"byte_size" bigint,
	"summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_transfer_packages_digest_shape" CHECK ("content_transfer_packages"."sha256" is null or "content_transfer_packages"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "content_transfer_packages_positive_size" CHECK ("content_transfer_packages"."byte_size" is null or "content_transfer_packages"."byte_size" > 0)
);
--> statement-breakpoint
CREATE TABLE "content_transfer_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_transfer_runs_progress_range" CHECK ("content_transfer_runs"."progress" between 0 and 100),
	CONSTRAINT "content_transfer_runs_valid_status" CHECK ("content_transfer_runs"."status" in ('pending', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "content_transfer_deliveries" ADD CONSTRAINT "content_transfer_deliveries_package_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_deliveries" ADD CONSTRAINT "content_transfer_deliveries_admin_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_packages" ADD CONSTRAINT "content_transfer_packages_admin_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_runs" ADD CONSTRAINT "content_transfer_runs_package_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_transfer_deliveries_package_idx" ON "content_transfer_deliveries" USING btree ("package_id","created_at");--> statement-breakpoint
CREATE INDEX "content_transfer_packages_history_idx" ON "content_transfer_packages" USING btree ("environment","direction","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_unique_pack_idx" ON "content_transfer_runs" USING btree ("package_id") WHERE "content_transfer_runs"."kind" = 'pack';--> statement-breakpoint
CREATE INDEX "content_transfer_runs_package_idx" ON "content_transfer_runs" USING btree ("package_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "content_transfer_runs_active_idx" ON "content_transfer_runs" USING btree ("kind","heartbeat_at") WHERE "content_transfer_runs"."status" in ('pending', 'running');