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
ALTER TABLE "content_transfer_uploads" ADD COLUMN "push_key_id" uuid;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD COLUMN "push_key_name" text;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD COLUMN "push_source_id" uuid;--> statement-breakpoint
ALTER TABLE "content_transfer_push_nonces" ADD CONSTRAINT "content_transfer_nonce_key_fk" FOREIGN KEY ("key_id") REFERENCES "public"."content_transfer_receiver_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_delivery_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."content_transfer_deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."content_transfer_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_pushes" ADD CONSTRAINT "content_transfer_push_target_fk" FOREIGN KEY ("target_id") REFERENCES "public"."content_transfer_targets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_receiver_keys" ADD CONSTRAINT "content_transfer_receiver_admin_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_transfer_nonce_expiry_idx" ON "content_transfer_push_nonces" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_push_run_idx" ON "content_transfer_pushes" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_receiver_key_idx" ON "content_transfer_receiver_keys" USING btree ("environment","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_target_origin_idx" ON "content_transfer_targets" USING btree ("environment","origin") WHERE "content_transfer_targets"."removed_at" is null;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD CONSTRAINT "content_transfer_upload_push_key_fk" FOREIGN KEY ("push_key_id") REFERENCES "public"."content_transfer_receiver_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_active_push_idx" ON "content_transfer_runs" USING btree ("package_id") WHERE "content_transfer_runs"."kind" = 'push' and "content_transfer_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_upload_push_source_idx" ON "content_transfer_uploads" USING btree ("push_key_id","push_source_id");