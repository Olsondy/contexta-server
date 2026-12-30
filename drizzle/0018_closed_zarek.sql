CREATE TABLE "content_transfer_previews" (
	"package_id" uuid NOT NULL,
	"book_code" text NOT NULL,
	"position" integer NOT NULL,
	"preview" jsonb NOT NULL,
	CONSTRAINT "content_transfer_previews_package_id_book_code_pk" PRIMARY KEY("package_id","book_code")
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
	CONSTRAINT "content_transfer_uploads_positive_size" CHECK ("content_transfer_uploads"."expected_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "content_transfer_previews" ADD CONSTRAINT "content_transfer_previews_package_id_content_transfer_uploads_package_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_uploads"("package_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_transfer_uploads" ADD CONSTRAINT "content_transfer_uploads_package_id_content_transfer_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."content_transfer_packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "content_transfer_uploads_expiry_idx" ON "content_transfer_uploads" USING btree ("expires_at") WHERE "content_transfer_uploads"."purged_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "content_transfer_runs_one_check_idx" ON "content_transfer_runs" USING btree ("kind") WHERE "content_transfer_runs"."kind" = 'check' and "content_transfer_runs"."status" in ('pending', 'running');