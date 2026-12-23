CREATE TYPE "public"."agent_conversation_mode" AS ENUM('content_operations');--> statement-breakpoint
CREATE TYPE "public"."agent_fact_state" AS ENUM('suggestion', 'confirmed', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."agent_message_kind" AS ENUM('text', 'activity', 'clarification', 'proposal_reference');--> statement-breakpoint
CREATE TYPE "public"."agent_message_role" AS ENUM('user', 'assistant', 'tool');--> statement-breakpoint
CREATE TYPE "public"."agent_message_status" AS ENUM('completed', 'interrupted');--> statement-breakpoint
CREATE TYPE "public"."agent_objective_status" AS ENUM('understanding', 'clarifying', 'awaiting_confirmation', 'paused', 'completed', 'rejected', 'failed');--> statement-breakpoint
CREATE TYPE "public"."agent_outcome_type" AS ENUM('direct_answer', 'approved_scheme', 'action_proposal', 'guidance');--> statement-breakpoint
CREATE TYPE "public"."agent_proposal_kind" AS ENUM('scheme_draft', 'clarification');--> statement-breakpoint
CREATE TYPE "public"."agent_proposal_status" AS ENUM('pending', 'applied', 'rejected', 'expired', 'conflicted');--> statement-breakpoint
CREATE TYPE "public"."agent_turn_trace_completeness" AS ENUM('complete', 'truncated', 'purged');--> statement-breakpoint
CREATE TYPE "public"."agent_turn_trace_payload_state" AS ENUM('available', 'truncated', 'purged');--> statement-breakpoint
CREATE TYPE "public"."agent_turn_trace_status" AS ENUM('running', 'completed', 'failed', 'interrupted', 'trace_incomplete');--> statement-breakpoint
CREATE TYPE "public"."agent_turn_trace_step_kind" AS ENUM('assistant_generation', 'tool_call', 'tool_result', 'repair', 'assistant_final', 'failure', 'interruption');--> statement-breakpoint
CREATE TYPE "public"."agent_turn_trace_step_status" AS ENUM('running', 'completed', 'failed', 'interrupted');--> statement-breakpoint
CREATE TYPE "public"."generation_batch_status" AS ENUM('pending', 'running', 'succeeded', 'partially_succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."generation_cost_source" AS ENUM('provider_reported', 'estimated', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."generation_provider_call_status" AS ENUM('running', 'succeeded', 'failed', 'unknown', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."generation_run_status" AS ENUM('pending', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."generation_stage_name" AS ENUM('content');--> statement-breakpoint
CREATE TYPE "public"."generation_stage_status" AS ENUM('pending', 'running', 'succeeded', 'failed', 'skipped');--> statement-breakpoint
CREATE TABLE "agent_conversation_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"fact_id" text NOT NULL,
	"scope_key" text DEFAULT '' NOT NULL,
	"revision" integer NOT NULL,
	"state" "agent_fact_state" NOT NULL,
	"value" jsonb NOT NULL,
	"value_hash" text NOT NULL,
	"source_message_id" uuid NOT NULL,
	"confidence_basis_points" integer,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "agent_conversation_facts_positive_revision" CHECK ("agent_conversation_facts"."revision" > 0),
	CONSTRAINT "agent_conversation_facts_confidence_range" CHECK ("agent_conversation_facts"."confidence_basis_points" is null or "agent_conversation_facts"."confidence_basis_points" between 0 and 10000),
	CONSTRAINT "agent_conversation_facts_superseded_shape" CHECK (("agent_conversation_facts"."state" = 'superseded' and "agent_conversation_facts"."superseded_at" is not null) or ("agent_conversation_facts"."state" <> 'superseded' and "agent_conversation_facts"."superseded_at" is null))
);
--> statement-breakpoint
CREATE TABLE "agent_conversation_objectives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"intent_key" text,
	"recipe_key" text,
	"status" "agent_objective_status" DEFAULT 'understanding' NOT NULL,
	"outcome_type" "agent_outcome_type",
	"outcome_ref" text,
	"agent_configuration" jsonb,
	"agent_configuration_hash" text,
	"created_by_admin_user_id" text NOT NULL,
	"paused_at" timestamp with time zone,
	"paused_from_status" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_objectives_positive_sequence" CHECK ("agent_conversation_objectives"."sequence" > 0),
	CONSTRAINT "agent_objectives_configuration_pair" CHECK (("agent_conversation_objectives"."agent_configuration" is null) = ("agent_conversation_objectives"."agent_configuration_hash" is null)),
	CONSTRAINT "agent_objectives_outcome_pair" CHECK (("agent_conversation_objectives"."outcome_type" is null and "agent_conversation_objectives"."outcome_ref" is null) or "agent_conversation_objectives"."outcome_type" is not null),
	CONSTRAINT "agent_objectives_paused_shape" CHECK (("agent_conversation_objectives"."status" = 'paused' and "agent_conversation_objectives"."paused_at" is not null and "agent_conversation_objectives"."paused_from_status" in ('understanding', 'clarifying', 'awaiting_confirmation')) or ("agent_conversation_objectives"."status" <> 'paused' and "agent_conversation_objectives"."paused_at" is null and "agent_conversation_objectives"."paused_from_status" is null))
);
--> statement-breakpoint
CREATE TABLE "agent_conversation_trace_payloads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"step_id" uuid NOT NULL,
	"state" "agent_turn_trace_payload_state" DEFAULT 'available' NOT NULL,
	"request_snapshot" jsonb,
	"response_snapshot" jsonb,
	"request_hash" text,
	"response_hash" text,
	"request_original_bytes" integer,
	"request_stored_bytes" integer,
	"response_original_bytes" integer,
	"response_stored_bytes" integer,
	"redactions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"purged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_trace_payloads_state_shape" CHECK (("agent_conversation_trace_payloads"."state" = 'purged' and "agent_conversation_trace_payloads"."purged_at" is not null and "agent_conversation_trace_payloads"."request_snapshot" is null and "agent_conversation_trace_payloads"."response_snapshot" is null) or ("agent_conversation_trace_payloads"."state" <> 'purged' and "agent_conversation_trace_payloads"."purged_at" is null))
);
--> statement-breakpoint
CREATE TABLE "agent_conversation_trace_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"turn_trace_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"kind" "agent_turn_trace_step_kind" NOT NULL,
	"status" "agent_turn_trace_step_status" DEFAULT 'running' NOT NULL,
	"call_key" text,
	"provider_call_id" uuid,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_trace_steps_positive_sequence" CHECK ("agent_conversation_trace_steps"."sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_conversation_turn_traces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"user_message_id" uuid NOT NULL,
	"assistant_message_id" uuid,
	"sequence" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" "agent_turn_trace_status" DEFAULT 'running' NOT NULL,
	"completeness" "agent_turn_trace_completeness" DEFAULT 'complete' NOT NULL,
	"context_summary" text NOT NULL,
	"context_snapshot" jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_turn_traces_positive_sequence" CHECK ("agent_conversation_turn_traces"."sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "agent_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" "agent_conversation_mode" NOT NULL,
	"target_type" text,
	"target_id" text,
	"title" text,
	"agent_configuration" jsonb NOT NULL,
	"agent_configuration_hash" text NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_conversations_target_pair" CHECK (("agent_conversations"."target_type" is null and "agent_conversations"."target_id" is null) or ("agent_conversations"."target_type" is not null and "agent_conversations"."target_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"role" "agent_message_role" NOT NULL,
	"kind" "agent_message_kind" DEFAULT 'text' NOT NULL,
	"status" "agent_message_status" DEFAULT 'completed' NOT NULL,
	"content" text,
	"structured_content" jsonb,
	"provider_version_id" uuid,
	"model_version_id" uuid,
	"model_selection" jsonb,
	"model_selection_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_messages_positive_sequence" CHECK ("agent_messages"."sequence" > 0),
	CONSTRAINT "agent_messages_content_shape" CHECK ("agent_messages"."content" is not null or "agent_messages"."structured_content" is not null),
	CONSTRAINT "agent_messages_model_selection_shape" CHECK (("agent_messages"."provider_version_id" is null and "agent_messages"."model_version_id" is null and "agent_messages"."model_selection" is null and "agent_messages"."model_selection_hash" is null) or ("agent_messages"."provider_version_id" is not null and "agent_messages"."model_version_id" is not null and "agent_messages"."model_selection" is not null and "agent_messages"."model_selection_hash" is not null))
);
--> statement-breakpoint
CREATE TABLE "agent_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"kind" "agent_proposal_kind" NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"schema_version" text NOT NULL,
	"input_summary" jsonb NOT NULL,
	"body" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"expected_target_version" text,
	"status" "agent_proposal_status" DEFAULT 'pending' NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"resolved_by_admin_user_id" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approved_generation_schemes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"schema_version" text NOT NULL,
	"intent_key" text NOT NULL,
	"title" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"objective_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"configuration" jsonb NOT NULL,
	"confirmed_facts_hash" text NOT NULL,
	"compiler_input_hash" text NOT NULL,
	"scheme_hash" text NOT NULL,
	"approved_by_admin_user_id" text NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generated_content_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_run_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"schema_version" text NOT NULL,
	"content_hash" text NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_batch_purposes" (
	"theme_scope_revision_id" uuid NOT NULL,
	"theme_id" uuid NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_batch_id" uuid NOT NULL,
	"purpose_id" uuid NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"selection_snapshot_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"approved_generation_scheme_id" uuid NOT NULL,
	"selection_snapshot_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"scheme_hash" text NOT NULL,
	"skip_rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"preflight" jsonb NOT NULL,
	"estimate" jsonb NOT NULL,
	"model_selection" jsonb NOT NULL,
	"model_selection_hash" text NOT NULL,
	"auto_tts_enabled" boolean DEFAULT false NOT NULL,
	"audio_selection" jsonb,
	"tts_execution_snapshot" jsonb,
	"tts_execution_hash" text,
	"status" "generation_batch_status" DEFAULT 'pending' NOT NULL,
	"requested_by_admin_user_id" text NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_batches_tts_execution_shape" CHECK (("generation_batches"."tts_execution_snapshot" is null and "generation_batches"."tts_execution_hash" is null) or ("generation_batches"."tts_execution_snapshot" is not null and "generation_batches"."tts_execution_hash" is not null))
);
--> statement-breakpoint
CREATE TABLE "generation_provider_calls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_type" "generation_provider_call_source_type" DEFAULT 'generation_run' NOT NULL,
	"source_id" text,
	"generation_run_id" uuid,
	"conversation_id" uuid,
	"turn_id" text,
	"stage" "generation_stage_name",
	"operation" text NOT NULL,
	"call_kind" text DEFAULT 'initial' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"parent_call_id" uuid,
	"retry_of_call_id" uuid,
	"fallback_of_call_id" uuid,
	"status" "generation_provider_call_status" DEFAULT 'running' NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"provider_version_id" uuid,
	"model_version_id" uuid,
	"routing_policy_version_id" uuid,
	"governed_prompt_bundle_version_id" uuid,
	"price_catalog_version_id" uuid,
	"supplier_request_id" text,
	"system_policy_version" text NOT NULL,
	"prompt_version_id" text NOT NULL,
	"prompt_bundle_version_id" text NOT NULL,
	"rendered_prompt_hash" text NOT NULL,
	"expected_schema_version" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_tokens" integer,
	"cache_read_tokens" integer,
	"cache_write_tokens" integer,
	"reasoning_tokens" integer,
	"cost_micros" bigint,
	"cost_currency" text,
	"cost_source" "generation_cost_source" DEFAULT 'unknown' NOT NULL,
	"latency_ms" integer,
	"response_headers_ms" integer,
	"first_content_ms" integer,
	"finish_reason" text,
	"error_category" text,
	"error_code" text,
	"error_message" text,
	"error_retryable" boolean,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "generation_provider_calls_positive_attempt" CHECK ("generation_provider_calls"."attempt" > 0),
	CONSTRAINT "generation_provider_calls_first_response_timing" CHECK (("generation_provider_calls"."response_headers_ms" is null or "generation_provider_calls"."response_headers_ms" >= 0) and ("generation_provider_calls"."first_content_ms" is null or "generation_provider_calls"."first_content_ms" >= 0)),
	CONSTRAINT "generation_provider_calls_source_shape" CHECK (("generation_provider_calls"."source_type" = 'generation_run' and "generation_provider_calls"."generation_run_id" is not null) or ("generation_provider_calls"."source_type" = 'scheme_turn' and "generation_provider_calls"."conversation_id" is not null and "generation_provider_calls"."turn_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "generation_run_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_run_id" uuid NOT NULL,
	"stage" "generation_stage_name" NOT NULL,
	"status" "generation_stage_status" DEFAULT 'pending' NOT NULL,
	"repair_count" integer DEFAULT 0 NOT NULL,
	"output_schema_version" text,
	"output_hash" text,
	"output" jsonb,
	"last_error" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_run_stages_repair_count_range" CHECK ("generation_run_stages"."repair_count" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "generation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"word_id" uuid NOT NULL,
	"generation_batch_id" uuid,
	"batch_purpose_id" uuid NOT NULL,
	"origin_generation_batch_id" uuid,
	"retry_of_generation_run_id" uuid,
	"approved_generation_scheme_id" uuid NOT NULL,
	"scheme_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"regeneration_key" text NOT NULL,
	"status" "generation_run_status" DEFAULT 'pending' NOT NULL,
	"input_schema_version" text NOT NULL,
	"input_hash" text NOT NULL,
	"input_snapshot" jsonb NOT NULL,
	"system_policy_version" text NOT NULL,
	"prompt_bundle_version_id" text NOT NULL,
	"routing_policy_version_id" text NOT NULL,
	"operator_note" text,
	"operator_note_hash" text,
	"word_revision_id" uuid,
	"requested_by_admin_user_id" text NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failed_stage" "generation_stage_name",
	"last_error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_runs_input_schema" CHECK ("generation_runs"."input_schema_version" in ('generation-input.v1', 'generation-input.v2'))
);
--> statement-breakpoint
CREATE TABLE "generation_selection_snapshot_words" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"selection_snapshot_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "generation_selection_snapshot_words_positive_position" CHECK ("generation_selection_snapshot_words"."position" > 0)
);
--> statement-breakpoint
CREATE TABLE "generation_selection_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schema_version" text DEFAULT 'generation-selection.v1' NOT NULL,
	"query" jsonb NOT NULL,
	"selection_hash" text NOT NULL,
	"word_count" integer NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_selection_snapshots_nonnegative_count" CHECK ("generation_selection_snapshots"."word_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "generation_provider_call_diagnostics" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"response_text" text,
	"validation_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_conversation_facts" ADD CONSTRAINT "agent_conversation_facts_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_facts" ADD CONSTRAINT "agent_conversation_facts_objective_id_agent_conversation_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."agent_conversation_objectives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_facts" ADD CONSTRAINT "agent_conversation_facts_source_message_id_agent_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."agent_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_facts" ADD CONSTRAINT "agent_conversation_facts_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_objectives" ADD CONSTRAINT "agent_conversation_objectives_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_objectives" ADD CONSTRAINT "agent_conversation_objectives_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_trace_payloads" ADD CONSTRAINT "agent_conversation_trace_payloads_step_id_agent_conversation_trace_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."agent_conversation_trace_steps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_trace_steps" ADD CONSTRAINT "agent_conversation_trace_steps_turn_trace_id_agent_conversation_turn_traces_id_fk" FOREIGN KEY ("turn_trace_id") REFERENCES "public"."agent_conversation_turn_traces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_trace_steps" ADD CONSTRAINT "agent_conversation_trace_steps_provider_call_id_generation_provider_calls_id_fk" FOREIGN KEY ("provider_call_id") REFERENCES "public"."generation_provider_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_turn_traces" ADD CONSTRAINT "agent_conversation_turn_traces_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_turn_traces" ADD CONSTRAINT "agent_conversation_turn_traces_objective_id_agent_conversation_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."agent_conversation_objectives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_turn_traces" ADD CONSTRAINT "agent_conversation_turn_traces_user_message_id_agent_messages_id_fk" FOREIGN KEY ("user_message_id") REFERENCES "public"."agent_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversation_turn_traces" ADD CONSTRAINT "agent_conversation_turn_traces_assistant_message_id_agent_messages_id_fk" FOREIGN KEY ("assistant_message_id") REFERENCES "public"."agent_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_objective_id_agent_conversation_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."agent_conversation_objectives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD CONSTRAINT "agent_messages_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_objective_id_agent_conversation_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."agent_conversation_objectives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_resolved_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("resolved_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approved_generation_schemes" ADD CONSTRAINT "approved_generation_schemes_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approved_generation_schemes" ADD CONSTRAINT "approved_generation_schemes_objective_id_agent_conversation_objectives_id_fk" FOREIGN KEY ("objective_id") REFERENCES "public"."agent_conversation_objectives"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approved_generation_schemes" ADD CONSTRAINT "approved_generation_schemes_proposal_id_agent_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."agent_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approved_generation_schemes" ADD CONSTRAINT "approved_generation_schemes_approved_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("approved_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_content_packages" ADD CONSTRAINT "generated_content_packages_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_content_packages" ADD CONSTRAINT "generated_content_packages_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_generation_batch_id_generation_batches_id_fk" FOREIGN KEY ("generation_batch_id") REFERENCES "public"."generation_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_purpose_id_learning_purposes_id_fk" FOREIGN KEY ("purpose_id") REFERENCES "public"."learning_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_selection_snapshot_id_generation_selection_snapshots_id_fk" FOREIGN KEY ("selection_snapshot_id") REFERENCES "public"."generation_selection_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batches" ADD CONSTRAINT "generation_batches_approved_generation_scheme_id_approved_generation_schemes_id_fk" FOREIGN KEY ("approved_generation_scheme_id") REFERENCES "public"."approved_generation_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batches" ADD CONSTRAINT "generation_batches_selection_snapshot_id_generation_selection_snapshots_id_fk" FOREIGN KEY ("selection_snapshot_id") REFERENCES "public"."generation_selection_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batches" ADD CONSTRAINT "generation_batches_proposal_id_agent_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."agent_proposals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_batches" ADD CONSTRAINT "generation_batches_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_conversation_id_agent_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."agent_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_routing_policy_version_id_generation_routing_policy_versions_id_fk" FOREIGN KEY ("routing_policy_version_id") REFERENCES "public"."generation_routing_policy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_governed_prompt_bundle_version_id_generation_prompt_bundle_versions_id_fk" FOREIGN KEY ("governed_prompt_bundle_version_id") REFERENCES "public"."generation_prompt_bundle_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_calls" ADD CONSTRAINT "generation_provider_calls_price_catalog_version_id_generation_price_catalog_versions_id_fk" FOREIGN KEY ("price_catalog_version_id") REFERENCES "public"."generation_price_catalog_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_run_stages" ADD CONSTRAINT "generation_run_stages_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_generation_batch_id_generation_batches_id_fk" FOREIGN KEY ("generation_batch_id") REFERENCES "public"."generation_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_batch_purpose_id_generation_batch_purposes_id_fk" FOREIGN KEY ("batch_purpose_id") REFERENCES "public"."generation_batch_purposes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_origin_generation_batch_id_generation_batches_id_fk" FOREIGN KEY ("origin_generation_batch_id") REFERENCES "public"."generation_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_retry_of_generation_run_id_generation_runs_id_fk" FOREIGN KEY ("retry_of_generation_run_id") REFERENCES "public"."generation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_approved_generation_scheme_id_approved_generation_schemes_id_fk" FOREIGN KEY ("approved_generation_scheme_id") REFERENCES "public"."approved_generation_schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_runs" ADD CONSTRAINT "generation_runs_requested_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("requested_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_selection_snapshot_words" ADD CONSTRAINT "generation_selection_snapshot_words_selection_snapshot_id_generation_selection_snapshots_id_fk" FOREIGN KEY ("selection_snapshot_id") REFERENCES "public"."generation_selection_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_selection_snapshot_words" ADD CONSTRAINT "generation_selection_snapshot_words_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_selection_snapshots" ADD CONSTRAINT "generation_selection_snapshots_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_conversation_facts_revision_idx" ON "agent_conversation_facts" USING btree ("conversation_id","fact_id","scope_key","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_conversation_facts_current_confirmed_idx" ON "agent_conversation_facts" USING btree ("objective_id","fact_id","scope_key") WHERE "agent_conversation_facts"."state" = 'confirmed';--> statement-breakpoint
CREATE INDEX "agent_conversation_facts_conversation_created_idx" ON "agent_conversation_facts" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_objectives_conversation_sequence_idx" ON "agent_conversation_objectives" USING btree ("conversation_id","sequence");--> statement-breakpoint
CREATE INDEX "agent_objectives_conversation_status_idx" ON "agent_conversation_objectives" USING btree ("conversation_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_objectives_one_foreground_idx" ON "agent_conversation_objectives" USING btree ("conversation_id") WHERE "agent_conversation_objectives"."status" in ('understanding', 'clarifying', 'awaiting_confirmation');--> statement-breakpoint
CREATE UNIQUE INDEX "agent_trace_payloads_step_idx" ON "agent_conversation_trace_payloads" USING btree ("step_id");--> statement-breakpoint
CREATE INDEX "agent_trace_payloads_state_updated_idx" ON "agent_conversation_trace_payloads" USING btree ("state","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_trace_steps_turn_sequence_idx" ON "agent_conversation_trace_steps" USING btree ("turn_trace_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_trace_steps_turn_call_key_idx" ON "agent_conversation_trace_steps" USING btree ("turn_trace_id","call_key") WHERE "agent_conversation_trace_steps"."call_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_trace_steps_provider_call_idx" ON "agent_conversation_trace_steps" USING btree ("provider_call_id") WHERE "agent_conversation_trace_steps"."provider_call_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_turn_traces_conversation_sequence_idx" ON "agent_conversation_turn_traces" USING btree ("conversation_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_turn_traces_conversation_idempotency_idx" ON "agent_conversation_turn_traces" USING btree ("conversation_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_turn_traces_user_message_idx" ON "agent_conversation_turn_traces" USING btree ("user_message_id");--> statement-breakpoint
CREATE INDEX "agent_turn_traces_retention_idx" ON "agent_conversation_turn_traces" USING btree ("completeness","completed_at","conversation_id");--> statement-breakpoint
CREATE INDEX "agent_conversations_mode_target_idx" ON "agent_conversations" USING btree ("mode","target_type","target_id");--> statement-breakpoint
CREATE INDEX "agent_conversations_actor_updated_idx" ON "agent_conversations" USING btree ("created_by_admin_user_id","updated_at");--> statement-breakpoint
CREATE INDEX "agent_conversations_configuration_idx" ON "agent_conversations" USING btree ("agent_configuration_hash","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_messages_conversation_sequence_idx" ON "agent_messages" USING btree ("conversation_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_messages_conversation_idempotency_idx" ON "agent_messages" USING btree ("conversation_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "agent_proposals_conversation_created_idx" ON "agent_proposals" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_proposals_target_status_idx" ON "agent_proposals" USING btree ("target_type","target_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "approved_generation_schemes_proposal_idx" ON "approved_generation_schemes" USING btree ("proposal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approved_generation_schemes_approval_idx" ON "approved_generation_schemes" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approved_generation_schemes_hash_idx" ON "approved_generation_schemes" USING btree ("scheme_hash");--> statement-breakpoint
CREATE INDEX "approved_generation_schemes_conversation_created_idx" ON "approved_generation_schemes" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generated_content_packages_run_idx" ON "generated_content_packages" USING btree ("generation_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generated_content_packages_revision_idx" ON "generated_content_packages" USING btree ("word_revision_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_batch_purposes_batch_purpose_idx" ON "generation_batch_purposes" USING btree ("generation_batch_id","purpose_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_batch_purposes_batch_wordbook_idx" ON "generation_batch_purposes" USING btree ("generation_batch_id","wordbook_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_batches_idempotency_idx" ON "generation_batches" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_batches_proposal_idx" ON "generation_batches" USING btree ("proposal_id");--> statement-breakpoint
CREATE INDEX "generation_batches_status_created_idx" ON "generation_batches" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "generation_batches_approved_scheme_idx" ON "generation_batches" USING btree ("approved_generation_scheme_id");--> statement-breakpoint
CREATE INDEX "generation_provider_calls_run_started_idx" ON "generation_provider_calls" USING btree ("generation_run_id","started_at");--> statement-breakpoint
CREATE INDEX "generation_provider_calls_conversation_turn_idx" ON "generation_provider_calls" USING btree ("conversation_id","turn_id","started_at");--> statement-breakpoint
CREATE INDEX "generation_provider_calls_source_started_idx" ON "generation_provider_calls" USING btree ("source_type","source_id","started_at");--> statement-breakpoint
CREATE INDEX "generation_provider_calls_usage_idx" ON "generation_provider_calls" USING btree ("provider","model","status","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_run_stages_run_stage_idx" ON "generation_run_stages" USING btree ("generation_run_id","stage");--> statement-breakpoint
CREATE INDEX "generation_run_stages_status_idx" ON "generation_run_stages" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_runs_idempotency_idx" ON "generation_runs" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_runs_batch_purpose_word_idx" ON "generation_runs" USING btree ("batch_purpose_id","word_id") WHERE "generation_runs"."retry_of_generation_run_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "generation_runs_active_batch_purpose_word_idx" ON "generation_runs" USING btree ("batch_purpose_id","word_id") WHERE "generation_runs"."status" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "generation_runs_word_revision_idx" ON "generation_runs" USING btree ("word_revision_id");--> statement-breakpoint
CREATE INDEX "generation_runs_status_created_idx" ON "generation_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "generation_runs_approved_scheme_idx" ON "generation_runs" USING btree ("approved_generation_scheme_id");--> statement-breakpoint
CREATE INDEX "generation_runs_origin_batch_idx" ON "generation_runs" USING btree ("origin_generation_batch_id");--> statement-breakpoint
CREATE INDEX "generation_runs_retry_of_idx" ON "generation_runs" USING btree ("retry_of_generation_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_selection_snapshot_words_member_idx" ON "generation_selection_snapshot_words" USING btree ("selection_snapshot_id","word_id");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_selection_snapshot_words_position_idx" ON "generation_selection_snapshot_words" USING btree ("selection_snapshot_id","position");--> statement-breakpoint
CREATE INDEX "generation_selection_snapshots_actor_created_idx" ON "generation_selection_snapshots" USING btree ("created_by_admin_user_id","created_at");--> statement-breakpoint
ALTER TABLE "generation_provider_call_diagnostics" ADD CONSTRAINT "generation_provider_call_diagnostics_call_id_generation_provider_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."generation_provider_calls"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_theme_id_content_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."content_themes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_theme_scope_fk" FOREIGN KEY ("theme_id","theme_scope_revision_id") REFERENCES "public"."content_theme_scope_revisions"("theme_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "generation_batch_purposes" ADD CONSTRAINT "generation_batch_purposes_wordbook_scope_fk" FOREIGN KEY ("wordbook_id","purpose_id","theme_id") REFERENCES "public"."wordbooks"("id","purpose_id","theme_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION "public"."protect_generation_group_binding"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.generation_batch_id, NEW.purpose_id, NEW.wordbook_id, NEW.theme_id, NEW.theme_scope_revision_id, NEW.selection_snapshot_id)
    IS DISTINCT FROM (OLD.generation_batch_id, OLD.purpose_id, OLD.wordbook_id, OLD.theme_id, OLD.theme_scope_revision_id, OLD.selection_snapshot_id) THEN
    RAISE EXCEPTION 'generation group ownership is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."protect_generation_group_binding"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "generation_batch_purposes_scope_immutable" BEFORE UPDATE ON "public"."generation_batch_purposes"
FOR EACH ROW EXECUTE FUNCTION "public"."protect_generation_group_binding"();
