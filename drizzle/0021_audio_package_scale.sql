CREATE TABLE "tts_bulk_export_packages" (
	"job_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"storage_backend" text NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"revision_count" integer NOT NULL,
	"item_count" integer NOT NULL,
	"object_purged_at" timestamp with time zone,
	CONSTRAINT "tts_bulk_export_packages_job_id_number_pk" PRIMARY KEY("job_id","number"),
	CONSTRAINT "tts_bulk_export_packages_sha256_shape" CHECK ("tts_bulk_export_packages"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_bulk_export_packages_counts" CHECK ("tts_bulk_export_packages"."number" > 0 and "tts_bulk_export_packages"."byte_size" > 0 and "tts_bulk_export_packages"."revision_count" > 0 and "tts_bulk_export_packages"."item_count" between 1 and 10000)
);
--> statement-breakpoint
ALTER TABLE "tts_import_jobs" DROP CONSTRAINT "tts_import_jobs_byte_size";--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ALTER COLUMN "sha256" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD COLUMN "upload_id" text;--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD COLUMN "upload_fingerprint" text;--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD COLUMN "received_bytes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tts_bulk_export_packages" ADD CONSTRAINT "tts_bulk_export_packages_job_id_tts_bulk_export_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."tts_bulk_export_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tts_bulk_export_packages_storage_object_idx" ON "tts_bulk_export_packages" USING btree ("storage_backend","object_key");--> statement-breakpoint
CREATE INDEX "tts_import_jobs_resume_idx" ON "tts_import_jobs" USING btree ("requested_by_admin_user_id","upload_fingerprint","byte_size") WHERE "tts_import_jobs"."status" = 'pending' and "tts_import_jobs"."upload_completed_at" is null and "tts_import_jobs"."object_purged_at" is null;--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD CONSTRAINT "tts_import_jobs_multipart_facts" CHECK (("tts_import_jobs"."upload_id" is null and "tts_import_jobs"."upload_fingerprint" is null and "tts_import_jobs"."sha256" is not null) or ("tts_import_jobs"."upload_id" is not null and coalesce("tts_import_jobs"."upload_fingerprint" ~ '^[a-f0-9]{64}$', false)));--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD CONSTRAINT "tts_import_jobs_received_bytes" CHECK ("tts_import_jobs"."received_bytes" between 0 and "tts_import_jobs"."byte_size");--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD CONSTRAINT "tts_import_jobs_byte_size" CHECK ("tts_import_jobs"."byte_size" between 1 and 2000000000);