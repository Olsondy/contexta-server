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
CREATE TABLE "content_transfer_import_details" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"data" jsonb NOT NULL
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
CREATE TABLE "content_transfer_previews" (
	"package_id" uuid NOT NULL,
	"book_code" text NOT NULL,
	"position" integer NOT NULL,
	"preview" jsonb NOT NULL,
	CONSTRAINT "content_transfer_previews_pk" PRIMARY KEY("package_id","book_code")
);
--> statement-breakpoint
CREATE TABLE "content_transfer_push_nonces" (
	"key_id" uuid NOT NULL,
	"nonce" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "content_transfer_push_nonces_pk" PRIMARY KEY("key_id","nonce")
);
--> statement-breakpoint
CREATE TABLE "content_transfer_pushes" (
	"delivery_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"sender_fingerprint" text NOT NULL,
	"remote_package_id" uuid
);
--> statement-breakpoint
CREATE TABLE "content_transfer_receiver_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"public_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"registered_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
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
CREATE TABLE "content_transfer_sender_keys" (
	"environment" text PRIMARY KEY NOT NULL,
	"fingerprint" text NOT NULL,
	"public_key" text NOT NULL,
	"encrypted_private_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_transfer_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment" text NOT NULL,
	"name" text NOT NULL,
	"origin" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "content_transfer_uploads" (
	"package_id" uuid PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"expected_bytes" bigint NOT NULL,
	"fingerprint" text NOT NULL,
	"storage_backend" text NOT NULL,
	"upload_id" text,
	"received_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"purged_at" timestamp with time zone,
	"source_environment" text,
	"exported_at" timestamp with time zone,
	"report" jsonb,
	"clips" jsonb,
	"push_key_id" uuid,
	"push_key_name" text,
	"push_source_id" uuid,
	CONSTRAINT "content_transfer_uploads_positive_size" CHECK ("content_transfer_uploads"."expected_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "content_transfer_deliveries" ADD CONSTRAINT "content_transfer_deliveries_package_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_deliveries" ADD CONSTRAINT "content_transfer_deliveries_admin_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_import_details" ADD CONSTRAINT "content_transfer_import_details_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."content_transfer_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_import_details" ADD CONSTRAINT "content_transfer_import_details_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_packages" ADD CONSTRAINT "content_transfer_packages_admin_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_previews" ADD CONSTRAINT "content_transfer_previews_upload_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_uploads"("package_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_push_nonces" ADD CONSTRAINT "content_transfer_nonce_key_fk" FOREIGN KEY ("key_id") REFERENCES "public"."content_transfer_receiver_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."content_transfer_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."content_transfer_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_target_fk" FOREIGN KEY ("target_id") REFERENCES "public"."content_transfer_targets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_receiver_keys" ADD CONSTRAINT "content_transfer_receiver_admin_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_runs" ADD CONSTRAINT "content_transfer_runs_package_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD CONSTRAINT "content_transfer_uploads_package_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD CONSTRAINT "content_transfer_upload_push_key_fk" FOREIGN KEY ("push_key_id") REFERENCES "public"."content_transfer_receiver_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_transfer_deliveries_package_idx" ON "content_transfer_deliveries" USING btree ("package_id","created_at");--> statement-breakpoint
CREATE INDEX "content_transfer_packages_history_idx" ON "content_transfer_packages" USING btree ("environment","direction","created_at","id");--> statement-breakpoint
CREATE INDEX "content_transfer_nonce_expiry_idx" ON "content_transfer_push_nonces" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_push_run_idx" ON "content_transfer_pushes" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_receiver_key_idx" ON "content_transfer_receiver_keys" USING btree ("environment","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_unique_pack_idx" ON "content_transfer_runs" USING btree ("package_id") WHERE "content_transfer_runs"."kind" = 'pack';--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_one_check_idx" ON "content_transfer_runs" USING btree ("kind") WHERE "content_transfer_runs"."kind" = 'check' and "content_transfer_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_one_inbound_idx" ON "content_transfer_runs" USING btree ((1)) WHERE "content_transfer_runs"."kind" in ('check', 'plan', 'import') and "content_transfer_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_active_push_idx" ON "content_transfer_runs" USING btree ("package_id") WHERE "content_transfer_runs"."kind" = 'push' and "content_transfer_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "content_transfer_runs_package_idx" ON "content_transfer_runs" USING btree ("package_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "content_transfer_runs_active_idx" ON "content_transfer_runs" USING btree ("kind","heartbeat_at") WHERE "content_transfer_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_target_origin_idx" ON "content_transfer_targets" USING btree ("environment","origin") WHERE "content_transfer_targets"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_upload_push_source_idx" ON "content_transfer_uploads" USING btree ("push_key_id","push_source_id");--> statement-breakpoint
CREATE INDEX "content_transfer_uploads_expiry_idx" ON "content_transfer_uploads" USING btree ("expires_at") WHERE "content_transfer_uploads"."purged_at" is null;