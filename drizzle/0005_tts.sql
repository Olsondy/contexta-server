CREATE TABLE "tts_reference_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"storage_backend" text NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"mime_type" text NOT NULL,
	"file_name" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_reference_assets_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "tts_reference_assets_size" CHECK ("tts_reference_assets"."byte_size" > 0 and "tts_reference_assets"."byte_size" <= 7340032),
	CONSTRAINT "tts_reference_assets_mime" CHECK ("tts_reference_assets"."mime_type" in ('audio/wav', 'audio/mpeg')),
	CONSTRAINT "tts_reference_assets_duration" CHECK ("tts_reference_assets"."duration_ms" > 0 and "tts_reference_assets"."duration_ms" <= 60000),
	CONSTRAINT "tts_reference_assets_sha256" CHECK ("tts_reference_assets"."sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "tts_voice_preparations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"reference_asset_id" uuid NOT NULL,
	"target_model" text NOT NULL,
	"prefix" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"supplier_voice_id" text,
	"error_code" text,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_voice_preparations_state" CHECK ("tts_voice_preparations"."state" in ('pending', 'submitting', 'preparing', 'ready', 'failed', 'unknown')),
	CONSTRAINT "tts_voice_preparations_identity" CHECK ("tts_voice_preparations"."state" not in ('preparing', 'ready') or "tts_voice_preparations"."supplier_voice_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "audio_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"storage_backend" text NOT NULL,
	"bucket_role" text NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"source_type" text NOT NULL,
	"source_ref_id" uuid NOT NULL,
	"provider_code" text,
	"voice_code" text,
	"object_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audio_assets_sha256_shape" CHECK ("audio_assets"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "audio_assets_byte_size_positive" CHECK ("audio_assets"."byte_size" > 0),
	CONSTRAINT "audio_assets_duration_positive" CHECK ("audio_assets"."duration_ms" > 0),
	CONSTRAINT "audio_assets_bucket_role" CHECK ("audio_assets"."bucket_role" in ('media', 'transfer')),
	CONSTRAINT "audio_assets_source_type" CHECK ("audio_assets"."source_type" in ('tts_generation', 'external_import'))
);
--> statement-breakpoint
CREATE TABLE "audio_playback_rate_limits" (
	"scope" text NOT NULL,
	"subject_digest" text NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"request_count" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "audio_playback_rate_limits_scope_subject_digest_pk" PRIMARY KEY("scope","subject_digest"),
	CONSTRAINT "audio_playback_rate_limits_scope" CHECK ("audio_playback_rate_limits"."scope" in ('account', 'client_session', 'network')),
	CONSTRAINT "audio_playback_rate_limits_digest_shape" CHECK ("audio_playback_rate_limits"."subject_digest" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "audio_playback_rate_limits_count_positive" CHECK ("audio_playback_rate_limits"."request_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "revision_audio_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"slot_key" text NOT NULL,
	"slot_instance_key" text NOT NULL,
	"content_ref" text,
	"source_text_hash" text NOT NULL,
	"binding_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"audio_asset_id" uuid NOT NULL,
	"bound_by_tts_job_item_id" uuid,
	"bound_by_tts_import_item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "revision_audio_bindings_slot_key" CHECK ("revision_audio_bindings"."slot_key" in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')),
	CONSTRAINT "revision_audio_bindings_source_hash_shape" CHECK ("revision_audio_bindings"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "revision_audio_bindings_version_positive" CHECK ("revision_audio_bindings"."binding_version" > 0),
	CONSTRAINT "revision_audio_bindings_single_source" CHECK (("revision_audio_bindings"."bound_by_tts_job_item_id" is not null)::int + ("revision_audio_bindings"."bound_by_tts_import_item_id" is not null)::int = 1),
	CONSTRAINT "revision_audio_bindings_status" CHECK ("revision_audio_bindings"."status" in ('active', 'stale', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "tts_bulk_export_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phonetic" text,
	"tts_bulk_export_job_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"word" text NOT NULL,
	"revision_number" integer NOT NULL,
	"content_type" text NOT NULL,
	"slot_instance_key" text NOT NULL,
	"content_ref" text,
	"accent" text NOT NULL,
	"source_text" text NOT NULL,
	"source_text_hash" text NOT NULL,
	"capability_source" text NOT NULL,
	"audio_file" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_bulk_export_items_position_positive" CHECK ("tts_bulk_export_items"."position" > 0),
	CONSTRAINT "tts_bulk_export_items_content_type" CHECK ("tts_bulk_export_items"."content_type" in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')),
	CONSTRAINT "tts_bulk_export_items_source_hash_shape" CHECK ("tts_bulk_export_items"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_bulk_export_items_capability_source" CHECK ("tts_bulk_export_items"."capability_source" in ('approved_scheme', 'active_agent_fallback')),
	CONSTRAINT "tts_bulk_export_items_revision_number_positive" CHECK ("tts_bulk_export_items"."revision_number" > 0),
	CONSTRAINT "tts_bulk_export_items_accent" CHECK ("tts_bulk_export_items"."accent" in ('american', 'british')),
	CONSTRAINT "tts_bulk_export_items_audio_file_shape" CHECK ("tts_bulk_export_items"."audio_file" ~ '^audio/[a-z0-9]+(-[a-z0-9]+)*/(pron/(us|uk)(-[a-f0-9]{64})?|v[1-9][0-9]*(-[1-9][0-9]*)?/(pron/(us|uk)|reading/reading-[1-9][0-9]*|questions/question-[1-9][0-9]*))\.mp3$')
);
--> statement-breakpoint
CREATE TABLE "tts_bulk_export_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schema_version" text DEFAULT 'tts-export-package.v4' NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"scope_snapshot" jsonb NOT NULL,
	"revision_count" integer DEFAULT 0 NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"storage_backend" text,
	"bucket_role" text,
	"object_key" text,
	"sha256" text,
	"mime_type" text,
	"byte_size" integer,
	"last_error" text,
	"object_purged_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_bulk_export_jobs_schema_version" CHECK ("tts_bulk_export_jobs"."schema_version" in ('tts-export-package.v2', 'tts-export-package.v3', 'tts-export-package.v4')),
	CONSTRAINT "tts_bulk_export_jobs_counts_nonnegative" CHECK ("tts_bulk_export_jobs"."revision_count" >= 0 and "tts_bulk_export_jobs"."item_count" >= 0),
	CONSTRAINT "tts_bulk_export_jobs_attempts_nonnegative" CHECK ("tts_bulk_export_jobs"."attempts" >= 0),
	CONSTRAINT "tts_bulk_export_jobs_max_attempts_positive" CHECK ("tts_bulk_export_jobs"."max_attempts" > 0),
	CONSTRAINT "tts_bulk_export_jobs_storage_facts_complete" CHECK (("tts_bulk_export_jobs"."storage_backend" is null and "tts_bulk_export_jobs"."bucket_role" is null and "tts_bulk_export_jobs"."object_key" is null and "tts_bulk_export_jobs"."sha256" is null and "tts_bulk_export_jobs"."mime_type" is null and "tts_bulk_export_jobs"."byte_size" is null) or ("tts_bulk_export_jobs"."storage_backend" is not null and "tts_bulk_export_jobs"."bucket_role" = 'transfer' and "tts_bulk_export_jobs"."object_key" is not null and "tts_bulk_export_jobs"."sha256" ~ '^[a-f0-9]{64}$' and "tts_bulk_export_jobs"."mime_type" = 'application/zip' and "tts_bulk_export_jobs"."byte_size" > 0))
);
--> statement-breakpoint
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
CREATE TABLE "tts_import_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reading_key" text DEFAULT '' NOT NULL,
	"phonetic" text,
	"tts_import_job_id" uuid NOT NULL,
	"manifest_item_id" uuid NOT NULL,
	"word_revision_id" uuid,
	"word_id" uuid,
	"slot_instance_key" text NOT NULL,
	"source_text_hash" text NOT NULL,
	"status" "job_status" NOT NULL,
	"outcome" text,
	"result_code" text,
	"media_object_key" text,
	"media_sha256" text,
	"audio_asset_id" uuid,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "tts_import_items_source_hash_shape" CHECK ("tts_import_items"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_import_items_outcome_state" CHECK (("tts_import_items"."status" = 'running' and "tts_import_items"."outcome" is null) or ("tts_import_items"."status" = 'succeeded' and "tts_import_items"."outcome" = 'succeeded') or ("tts_import_items"."status" = 'failed' and "tts_import_items"."outcome" in ('rejected', 'failed'))),
	CONSTRAINT "tts_import_items_media_facts_complete" CHECK (("tts_import_items"."media_object_key" is null and "tts_import_items"."media_sha256" is null) or ("tts_import_items"."media_object_key" is not null and "tts_import_items"."media_sha256" ~ '^[a-f0-9]{64}$'))
);
--> statement-breakpoint
CREATE TABLE "tts_import_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"storage_backend" text NOT NULL,
	"bucket_role" text DEFAULT 'transfer' NOT NULL,
	"object_key" text NOT NULL,
	"sha256" text,
	"upload_id" text,
	"upload_fingerprint" text,
	"mime_type" text DEFAULT 'application/zip' NOT NULL,
	"byte_size" integer NOT NULL,
	"received_bytes" integer DEFAULT 0 NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"item_count" integer DEFAULT 0 NOT NULL,
	"succeeded_count" integer DEFAULT 0 NOT NULL,
	"rejected_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"object_purged_at" timestamp with time zone,
	"upload_completed_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_import_jobs_bucket_role" CHECK ("tts_import_jobs"."bucket_role" = 'transfer'),
	CONSTRAINT "tts_import_jobs_sha256_shape" CHECK ("tts_import_jobs"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_import_jobs_mime_type" CHECK ("tts_import_jobs"."mime_type" = 'application/zip'),
	CONSTRAINT "tts_import_jobs_byte_size" CHECK ("tts_import_jobs"."byte_size" between 1 and 2000000000),
	CONSTRAINT "tts_import_jobs_attempts_nonnegative" CHECK ("tts_import_jobs"."attempts" >= 0),
	CONSTRAINT "tts_import_jobs_max_attempts_positive" CHECK ("tts_import_jobs"."max_attempts" > 0),
	CONSTRAINT "tts_import_jobs_counts_nonnegative" CHECK ("tts_import_jobs"."item_count" >= 0 and "tts_import_jobs"."succeeded_count" >= 0 and "tts_import_jobs"."rejected_count" >= 0 and "tts_import_jobs"."failed_count" >= 0),
	CONSTRAINT "tts_import_jobs_multipart_facts" CHECK (("tts_import_jobs"."upload_id" is null and "tts_import_jobs"."upload_fingerprint" is null and "tts_import_jobs"."sha256" is not null) or ("tts_import_jobs"."upload_id" is not null and coalesce("tts_import_jobs"."upload_fingerprint" ~ '^[a-f0-9]{64}$', false))),
	CONSTRAINT "tts_import_jobs_received_bytes" CHECK ("tts_import_jobs"."received_bytes" between 0 and "tts_import_jobs"."byte_size")
);
--> statement-breakpoint
CREATE TABLE "tts_job_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reading_key" text DEFAULT '' NOT NULL,
	"phonetic" text,
	"tts_job_id" uuid NOT NULL,
	"word_revision_id" uuid,
	"word_id" uuid,
	"voice_version_id" uuid,
	"position" integer NOT NULL,
	"slot_key" text NOT NULL,
	"slot_instance_key" text NOT NULL,
	"content_ref" text,
	"source_text" text NOT NULL,
	"source_text_hash" text NOT NULL,
	"capability_hash" text NOT NULL,
	"capability_snapshot" jsonb NOT NULL,
	"language" text NOT NULL,
	"accent" text NOT NULL,
	"binding_mode" text DEFAULT 'fill_missing' NOT NULL,
	"expected_binding_version" integer DEFAULT 0 NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"audio_asset_id" uuid,
	"error_code" text,
	"error_retryable" boolean,
	"last_error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_job_items_position_positive" CHECK ("tts_job_items"."position" > 0),
	CONSTRAINT "tts_job_items_source_hash_shape" CHECK ("tts_job_items"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_job_items_capability_hash_shape" CHECK ("tts_job_items"."capability_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_job_items_slot_key" CHECK ("tts_job_items"."slot_key" in ('word.pronunciation.us', 'word.pronunciation.uk', 'card.reading', 'question.context')),
	CONSTRAINT "tts_job_items_language" CHECK ("tts_job_items"."language" = 'en'),
	CONSTRAINT "tts_job_items_accent" CHECK ("tts_job_items"."accent" in ('american', 'british')),
	CONSTRAINT "tts_job_items_binding_mode" CHECK ("tts_job_items"."binding_mode" in ('fill_missing', 'replace')),
	CONSTRAINT "tts_job_items_expected_binding_version_nonnegative" CHECK ("tts_job_items"."expected_binding_version" >= 0),
	CONSTRAINT "tts_job_items_target" CHECK (("tts_job_items"."word_id" is null and "tts_job_items"."word_revision_id" is not null)
        or ("tts_job_items"."word_id" is not null and "tts_job_items"."word_revision_id" is null
          and (("tts_job_items"."slot_key" = 'word.pronunciation.us' and "tts_job_items"."accent" = 'american')
            or ("tts_job_items"."slot_key" = 'word.pronunciation.uk' and "tts_job_items"."accent" = 'british'))))
);
--> statement-breakpoint
CREATE TABLE "tts_job_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"wordbook_id" uuid,
	"mode" text NOT NULL,
	"slot_keys" text[],
	"revision_count" integer NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_job_batches_scope" CHECK ("tts_job_batches"."scope" in ('wordbook', 'selection')),
	CONSTRAINT "tts_job_batches_wordbook_scope" CHECK ("tts_job_batches"."scope" = 'selection' or "tts_job_batches"."wordbook_id" is not null),
	CONSTRAINT "tts_job_batches_mode" CHECK ("tts_job_batches"."mode" in ('fill_missing', 'replace')),
	CONSTRAINT "tts_job_batches_slot_keys" CHECK ("tts_job_batches"."slot_keys" is null or ("tts_job_batches"."mode" = 'replace' and cardinality("tts_job_batches"."slot_keys") > 0)),
	CONSTRAINT "tts_job_batches_revision_count_positive" CHECK ("tts_job_batches"."revision_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "tts_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger" text NOT NULL,
	"status" "job_status" DEFAULT 'pending' NOT NULL,
	"execution_snapshot" jsonb,
	"source_generation_run_id" uuid,
	"root_generation_run_id" uuid,
	"resolved_generation_run_id" uuid,
	"target_revision_id" uuid,
	"retry_of_tts_job_id" uuid,
	"batch_id" uuid,
	"failure_code" text,
	"requested_by_admin_user_id" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"last_error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_jobs_execution_required" CHECK ("tts_jobs"."execution_snapshot" is not null or ("tts_jobs"."status" = 'failed' and "tts_jobs"."failure_code" is not null and "tts_jobs"."root_generation_run_id" is not null)),
	CONSTRAINT "tts_jobs_recovery_target" CHECK (("tts_jobs"."resolved_generation_run_id" is null) = ("tts_jobs"."target_revision_id" is null)),
	CONSTRAINT "tts_jobs_trigger" CHECK ("tts_jobs"."trigger" in ('automatic', 'manual', 'external_import')),
	CONSTRAINT "tts_jobs_attempts_nonnegative" CHECK ("tts_jobs"."attempts" >= 0),
	CONSTRAINT "tts_jobs_max_attempts_positive" CHECK ("tts_jobs"."max_attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "tts_provider_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tts_job_id" uuid NOT NULL,
	"tts_job_item_id" uuid NOT NULL,
	"provider_version_id" uuid,
	"voice_version_id" uuid,
	"attempt" integer NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"adapter_key" text NOT NULL,
	"provider_code" text NOT NULL,
	"voice_code" text NOT NULL,
	"supplier_voice_id" text,
	"synthesis_model" text,
	"source_text_hash" text NOT NULL,
	"supplier_request_id" text,
	"input_characters" integer,
	"input_bytes" integer,
	"provider_reported_text_bytes" integer,
	"latency_ms" integer,
	"error_category" text,
	"error_code" text,
	"error_message" text,
	"error_retryable" boolean,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "tts_provider_calls_attempt_positive" CHECK ("tts_provider_calls"."attempt" > 0),
	CONSTRAINT "tts_provider_calls_status" CHECK ("tts_provider_calls"."status" in ('running', 'succeeded', 'failed', 'unknown', 'cancelled')),
	CONSTRAINT "tts_provider_calls_source_hash_shape" CHECK ("tts_provider_calls"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "tts_provider_calls_usage_nonnegative" CHECK (("tts_provider_calls"."input_characters" is null or "tts_provider_calls"."input_characters" >= 0)
        and ("tts_provider_calls"."input_bytes" is null or "tts_provider_calls"."input_bytes" >= 0)
        and ("tts_provider_calls"."provider_reported_text_bytes" is null or "tts_provider_calls"."provider_reported_text_bytes" >= 0)),
	CONSTRAINT "tts_provider_calls_latency_nonnegative" CHECK ("tts_provider_calls"."latency_ms" is null or "tts_provider_calls"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tts_connection_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"environment" "generation_environment" NOT NULL,
	"status" "generation_connection_check_status" NOT NULL,
	"latency_ms" integer,
	"error_code" text,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_by_admin_user_id" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_connection_checks_latency_nonnegative" CHECK ("tts_connection_checks"."latency_ms" is null or "tts_connection_checks"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tts_provider_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'inactive' NOT NULL,
	"display_name" text NOT NULL,
	"remark" text,
	"adapter_key" text NOT NULL,
	"base_url" text NOT NULL,
	"allowed_environments" jsonb NOT NULL,
	"capabilities" jsonb NOT NULL,
	"encrypted_credentials" text NOT NULL,
	"credentials_hint" text NOT NULL,
	"credentials_encryption_version" integer DEFAULT 1 NOT NULL,
	"credentials_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"validated_at" timestamp with time zone,
	"validated_by_admin_user_id" text,
	"archived_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_provider_versions_positive_version" CHECK ("tts_provider_versions"."version" > 0),
	CONSTRAINT "tts_provider_versions_credentials_hint_length" CHECK (length("tts_provider_versions"."credentials_hint") <= 4),
	CONSTRAINT "tts_provider_versions_credentials_encryption_version" CHECK ("tts_provider_versions"."credentials_encryption_version" = 1)
);
--> statement-breakpoint
CREATE TABLE "tts_voice_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_code" text NOT NULL,
	"voice_code" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'inactive' NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"supplier_voice_id" text NOT NULL,
	"mode" text DEFAULT 'direct' NOT NULL,
	"synthesis_model" text,
	"reference_asset_id" uuid,
	"reference_text" text,
	"preparation_id" uuid,
	"display_name" text NOT NULL,
	"language" text NOT NULL,
	"accent" text,
	"allowed_environments" jsonb NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"validated_at" timestamp with time zone,
	"validated_by_admin_user_id" text,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_voice_versions_positive_version" CHECK ("tts_voice_versions"."version" > 0),
	CONSTRAINT "tts_voice_versions_language" CHECK ("tts_voice_versions"."language" = 'en'),
	CONSTRAINT "tts_voice_versions_accent" CHECK ("tts_voice_versions"."accent" in ('american', 'british')),
	CONSTRAINT "tts_voice_versions_mode" CHECK (("tts_voice_versions"."mode" = 'direct' and "tts_voice_versions"."reference_asset_id" is null and "tts_voice_versions"."preparation_id" is null) or ("tts_voice_versions"."mode" = 'reference' and "tts_voice_versions"."reference_asset_id" is not null and "tts_voice_versions"."synthesis_model" is not null)),
	CONSTRAINT "tts_voice_versions_reference_text" CHECK ("tts_voice_versions"."reference_text" is null or ("tts_voice_versions"."mode" = 'reference' and char_length("tts_voice_versions"."reference_text") between 1 and 500))
);
--> statement-breakpoint
CREATE TABLE "tts_default_voices" (
	"provider_code" text NOT NULL,
	"accent" text NOT NULL,
	"voice_code" text NOT NULL,
	"updated_by_admin_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tts_default_voices_provider_code_accent_pk" PRIMARY KEY("provider_code","accent"),
	CONSTRAINT "tts_default_voices_accent" CHECK ("tts_default_voices"."accent" in ('american', 'british'))
);
--> statement-breakpoint
CREATE TABLE "word_pronunciation_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reading_key" text DEFAULT '' NOT NULL,
	"phonetic" text,
	"word_id" uuid NOT NULL,
	"accent" text NOT NULL,
	"source_text_hash" text NOT NULL,
	"binding_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"audio_asset_id" uuid NOT NULL,
	"bound_by_tts_job_item_id" uuid,
	"bound_by_tts_import_item_id" uuid,
	"backfilled_from_revision_binding_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "word_pronunciation_bindings_accent" CHECK ("word_pronunciation_bindings"."accent" in ('american', 'british')),
	CONSTRAINT "word_pronunciation_bindings_hash_shape" CHECK ("word_pronunciation_bindings"."source_text_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "word_pronunciation_bindings_version_positive" CHECK ("word_pronunciation_bindings"."binding_version" > 0),
	CONSTRAINT "word_pronunciation_bindings_status" CHECK ("word_pronunciation_bindings"."status" in ('active', 'stale', 'superseded')),
	CONSTRAINT "word_pronunciation_bindings_single_source" CHECK (num_nonnulls("word_pronunciation_bindings"."bound_by_tts_job_item_id", "word_pronunciation_bindings"."bound_by_tts_import_item_id", "word_pronunciation_bindings"."backfilled_from_revision_binding_id") = 1)
);
--> statement-breakpoint
ALTER TABLE "revision_audio_bindings" ADD CONSTRAINT "revision_audio_bindings_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_audio_bindings" ADD CONSTRAINT "revision_audio_bindings_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_audio_bindings" ADD CONSTRAINT "revision_audio_bindings_bound_by_tts_job_item_id_tts_job_items_id_fk" FOREIGN KEY ("bound_by_tts_job_item_id") REFERENCES "public"."tts_job_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revision_audio_bindings" ADD CONSTRAINT "revision_audio_bindings_bound_by_tts_import_item_id_tts_import_items_id_fk" FOREIGN KEY ("bound_by_tts_import_item_id") REFERENCES "public"."tts_import_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_bulk_export_items" ADD CONSTRAINT "tts_bulk_export_items_tts_bulk_export_job_id_tts_bulk_export_jobs_id_fk" FOREIGN KEY ("tts_bulk_export_job_id") REFERENCES "public"."tts_bulk_export_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_bulk_export_items" ADD CONSTRAINT "tts_bulk_export_items_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_bulk_export_jobs" ADD CONSTRAINT "tts_bulk_export_jobs_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_bulk_export_packages" ADD CONSTRAINT "tts_bulk_export_packages_job_id_tts_bulk_export_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."tts_bulk_export_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_import_items" ADD CONSTRAINT "tts_import_items_tts_import_job_id_tts_import_jobs_id_fk" FOREIGN KEY ("tts_import_job_id") REFERENCES "public"."tts_import_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_import_items" ADD CONSTRAINT "tts_import_items_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_import_items" ADD CONSTRAINT "tts_import_items_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_import_jobs" ADD CONSTRAINT "tts_import_jobs_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_tts_job_id_tts_jobs_id_fk" FOREIGN KEY ("tts_job_id") REFERENCES "public"."tts_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_source_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("source_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_calls" ADD CONSTRAINT "tts_provider_calls_tts_job_id_tts_jobs_id_fk" FOREIGN KEY ("tts_job_id") REFERENCES "public"."tts_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_calls" ADD CONSTRAINT "tts_provider_calls_tts_job_item_id_tts_job_items_id_fk" FOREIGN KEY ("tts_job_item_id") REFERENCES "public"."tts_job_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_calls" ADD CONSTRAINT "tts_provider_calls_provider_version_id_tts_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."tts_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_calls" ADD CONSTRAINT "tts_provider_calls_voice_version_id_tts_voice_versions_id_fk" FOREIGN KEY ("voice_version_id") REFERENCES "public"."tts_voice_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_connection_checks" ADD CONSTRAINT "tts_connection_checks_provider_version_id_tts_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."tts_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_connection_checks" ADD CONSTRAINT "tts_connection_checks_checked_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("checked_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_versions" ADD CONSTRAINT "tts_provider_versions_validated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("validated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_versions" ADD CONSTRAINT "tts_provider_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_provider_versions" ADD CONSTRAINT "tts_provider_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_provider_version_id_tts_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."tts_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_validated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("validated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_audio_asset_id_audio_assets_id_fk" FOREIGN KEY ("audio_asset_id") REFERENCES "public"."audio_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_bound_by_tts_job_item_id_tts_job_items_id_fk" FOREIGN KEY ("bound_by_tts_job_item_id") REFERENCES "public"."tts_job_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_bound_by_tts_import_item_id_tts_import_items_id_fk" FOREIGN KEY ("bound_by_tts_import_item_id") REFERENCES "public"."tts_import_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "word_pronunciation_bindings" ADD CONSTRAINT "word_pronunciation_bindings_backfilled_from_revision_binding_id_revision_audio_bindings_id_fk" FOREIGN KEY ("backfilled_from_revision_binding_id") REFERENCES "public"."revision_audio_bindings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_import_items" ADD CONSTRAINT "tts_import_items_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_items" ADD CONSTRAINT "tts_job_items_voice_version_id_tts_voice_versions_id_fk" FOREIGN KEY ("voice_version_id") REFERENCES "public"."tts_voice_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audio_assets_storage_object_idx" ON "audio_assets" USING btree ("storage_backend","object_key") WHERE "audio_assets"."object_deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "audio_assets_sha256_mime_idx" ON "audio_assets" USING btree ("sha256","mime_type") WHERE "audio_assets"."object_deleted_at" is null;--> statement-breakpoint
CREATE INDEX "audio_assets_source_idx" ON "audio_assets" USING btree ("source_type","source_ref_id");--> statement-breakpoint
CREATE INDEX "audio_playback_rate_limits_updated_idx" ON "audio_playback_rate_limits" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "revision_audio_bindings_revision_slot_version_idx" ON "revision_audio_bindings" USING btree ("word_revision_id","slot_instance_key","binding_version");--> statement-breakpoint
CREATE UNIQUE INDEX "revision_audio_bindings_current_slot_idx" ON "revision_audio_bindings" USING btree ("word_revision_id","slot_instance_key") WHERE "revision_audio_bindings"."status" in ('active', 'stale');--> statement-breakpoint
CREATE INDEX "revision_audio_bindings_asset_idx" ON "revision_audio_bindings" USING btree ("audio_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_bulk_export_items_job_position_idx" ON "tts_bulk_export_items" USING btree ("tts_bulk_export_job_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_bulk_export_items_job_audio_file_idx" ON "tts_bulk_export_items" USING btree ("tts_bulk_export_job_id","audio_file");--> statement-breakpoint
CREATE INDEX "tts_bulk_export_items_revision_idx" ON "tts_bulk_export_items" USING btree ("word_revision_id");--> statement-breakpoint
CREATE INDEX "tts_bulk_export_jobs_claim_idx" ON "tts_bulk_export_jobs" USING btree ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_bulk_export_packages_storage_object_idx" ON "tts_bulk_export_packages" USING btree ("storage_backend","object_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_import_items_job_manifest_item_idx" ON "tts_import_items" USING btree ("tts_import_job_id","manifest_item_id");--> statement-breakpoint
CREATE INDEX "tts_import_items_revision_idx" ON "tts_import_items" USING btree ("word_revision_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_import_jobs_storage_object_idx" ON "tts_import_jobs" USING btree ("storage_backend","object_key");--> statement-breakpoint
CREATE INDEX "tts_import_jobs_claim_idx" ON "tts_import_jobs" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "tts_import_jobs_resume_idx" ON "tts_import_jobs" USING btree ("requested_by_admin_user_id","upload_fingerprint","byte_size") WHERE "tts_import_jobs"."status" = 'pending' and "tts_import_jobs"."upload_completed_at" is null and "tts_import_jobs"."object_purged_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "tts_job_items_job_position_idx" ON "tts_job_items" USING btree ("tts_job_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_job_items_job_slot_instance_idx" ON "tts_job_items" USING btree ("tts_job_id","word_revision_id","slot_instance_key");--> statement-breakpoint
CREATE INDEX "tts_job_items_revision_idx" ON "tts_job_items" USING btree ("word_revision_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_job_items_active_source_idx" ON "tts_job_items" USING btree ("word_revision_id","slot_instance_key","source_text_hash") WHERE "tts_job_items"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "tts_jobs_claim_idx" ON "tts_jobs" USING btree ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_jobs_source_generation_run_idx" ON "tts_jobs" USING btree ("source_generation_run_id") WHERE "tts_jobs"."source_generation_run_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tts_provider_calls_item_attempt_idx" ON "tts_provider_calls" USING btree ("tts_job_item_id","attempt");--> statement-breakpoint
CREATE INDEX "tts_provider_calls_job_started_idx" ON "tts_provider_calls" USING btree ("tts_job_id","started_at");--> statement-breakpoint
CREATE INDEX "tts_provider_calls_provider_started_idx" ON "tts_provider_calls" USING btree ("provider_code","status","started_at");--> statement-breakpoint
CREATE INDEX "tts_connection_checks_provider_environment_idx" ON "tts_connection_checks" USING btree ("provider_version_id","environment","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_provider_versions_code_version_idx" ON "tts_provider_versions" USING btree ("code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_provider_versions_single_active_idx" ON "tts_provider_versions" USING btree ("status") WHERE "tts_provider_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "tts_provider_versions_status_created_idx" ON "tts_provider_versions" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_voice_versions_code_version_idx" ON "tts_voice_versions" USING btree ("provider_code","voice_code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_voice_versions_supplier_version_idx" ON "tts_voice_versions" USING btree ("provider_version_id","supplier_voice_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_voice_versions_one_active_idx" ON "tts_voice_versions" USING btree ("provider_code","voice_code") WHERE "tts_voice_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "tts_voice_versions_provider_status_idx" ON "tts_voice_versions" USING btree ("provider_version_id","status");
--> statement-breakpoint
ALTER TABLE "tts_reference_assets" ADD CONSTRAINT "tts_reference_assets_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_provider_version_id_tts_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."tts_provider_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_reference_asset_id_tts_reference_assets_id_fk" FOREIGN KEY ("reference_asset_id") REFERENCES "public"."tts_reference_assets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tts_voice_preparations" ADD CONSTRAINT "tts_voice_preparations_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tts_voice_preparations_poll_idx" ON "tts_voice_preparations" USING btree ("state","next_attempt_at");
--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_reference_asset_id_tts_reference_assets_id_fk" FOREIGN KEY ("reference_asset_id") REFERENCES "public"."tts_reference_assets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tts_voice_versions" ADD CONSTRAINT "tts_voice_versions_preparation_id_tts_voice_preparations_id_fk" FOREIGN KEY ("preparation_id") REFERENCES "public"."tts_voice_preparations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_root_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("root_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_resolved_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("resolved_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_target_revision_id_word_revisions_id_fk" FOREIGN KEY ("target_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_retry_of_tts_job_id_tts_jobs_id_fk" FOREIGN KEY ("retry_of_tts_job_id") REFERENCES "public"."tts_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tts_jobs_root_generation_run_idx" ON "tts_jobs" USING btree ("root_generation_run_id") WHERE "tts_jobs"."root_generation_run_id" is not null;--> statement-breakpoint
CREATE INDEX "tts_jobs_retry_of_idx" ON "tts_jobs" USING btree ("retry_of_tts_job_id");--> statement-breakpoint
ALTER TABLE "tts_job_batches" ADD CONSTRAINT "tts_job_batches_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tts_job_batches" ADD CONSTRAINT "tts_job_batches_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tts_job_batches_wordbook_idx" ON "tts_job_batches" USING btree ("wordbook_id");--> statement-breakpoint
ALTER TABLE "tts_jobs" ADD CONSTRAINT "tts_jobs_batch_id_tts_job_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."tts_job_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "word_pronunciation_bindings_version_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent","reading_key","binding_version");--> statement-breakpoint
CREATE UNIQUE INDEX "word_pronunciation_bindings_current_idx" ON "word_pronunciation_bindings" USING btree ("word_id","accent","reading_key") WHERE "word_pronunciation_bindings"."status" in ('active', 'stale');--> statement-breakpoint
CREATE INDEX "word_pronunciation_bindings_asset_idx" ON "word_pronunciation_bindings" USING btree ("audio_asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_job_items_job_word_accent_idx" ON "tts_job_items" USING btree ("tts_job_id","word_id","accent","reading_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tts_job_items_active_word_source_idx" ON "tts_job_items" USING btree ("word_id","accent","reading_key","source_text_hash") WHERE "tts_job_items"."word_id" is not null and "tts_job_items"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "tts_jobs_batch_idx" ON "tts_jobs" USING btree ("batch_id") WHERE "tts_jobs"."batch_id" is not null;--> statement-breakpoint
ALTER TABLE "tts_default_voices" ADD CONSTRAINT "tts_default_voices_updated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("updated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;
