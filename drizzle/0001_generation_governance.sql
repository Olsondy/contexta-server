CREATE TYPE "public"."generation_connection_check_status" AS ENUM('passed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."generation_environment" AS ENUM('local', 'test', 'staging', 'production');--> statement-breakpoint
CREATE TYPE "public"."generation_governance_validation_status" AS ENUM('pending', 'passed', 'failed', 'stale');--> statement-breakpoint
CREATE TYPE "public"."generation_governance_version_status" AS ENUM('draft', 'active', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."generation_prompt_purpose" AS ENUM('agent_interaction', 'content_stage');--> statement-breakpoint
CREATE TYPE "public"."generation_provider_call_source_type" AS ENUM('scheme_turn', 'generation_run');--> statement-breakpoint
CREATE TYPE "public"."generation_provider_protocol" AS ENUM('openai-compatible', 'openai-responses', 'anthropic', 'cli-bridge', 'mock');--> statement-breakpoint
CREATE TABLE "agent_copy_scopes" (
	"scope" text PRIMARY KEY NOT NULL,
	"current_version_id" uuid NOT NULL,
	"updated_by_admin_user_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_copy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"base_version_id" uuid,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_copy_versions_positive_version" CHECK ("agent_copy_versions"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "generation_connection_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"model_version_id" uuid,
	"environment" "generation_environment" NOT NULL,
	"status" "generation_connection_check_status" NOT NULL,
	"latency_ms" integer,
	"error_code" text,
	"error_message" text,
	"checked_by_admin_user_id" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_connection_checks_latency" CHECK ("generation_connection_checks"."latency_ms" is null or "generation_connection_checks"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "generation_model_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_code" text NOT NULL,
	"model_code" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'draft' NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"supplier_model_id" text NOT NULL,
	"display_name" text NOT NULL,
	"context_window_tokens" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"capabilities" jsonb NOT NULL,
	"allowed_operations" jsonb NOT NULL,
	"allowed_environments" jsonb NOT NULL,
	"disabled_reason" text,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"validated_at" timestamp with time zone,
	"validated_by_admin_user_id" text,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_model_versions_positive_version" CHECK ("generation_model_versions"."version" > 0),
	CONSTRAINT "generation_model_versions_token_limits" CHECK ("generation_model_versions"."context_window_tokens" > 0 and "generation_model_versions"."max_output_tokens" > 0 and "generation_model_versions"."max_output_tokens" <= "generation_model_versions"."context_window_tokens")
);
--> statement-breakpoint
CREATE TABLE "generation_price_catalog_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'draft' NOT NULL,
	"provider_version_id" uuid NOT NULL,
	"model_version_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"unit_tokens" integer DEFAULT 1000000 NOT NULL,
	"input_cost_micros" bigint,
	"output_cost_micros" bigint,
	"cache_read_cost_micros" bigint,
	"cache_write_cost_micros" bigint,
	"effective_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_price_catalog_versions_positive_version" CHECK ("generation_price_catalog_versions"."version" > 0),
	CONSTRAINT "generation_price_catalog_versions_unit_tokens" CHECK ("generation_price_catalog_versions"."unit_tokens" > 0)
);
--> statement-breakpoint
CREATE TABLE "generation_prompt_bundle_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"purpose" "generation_prompt_purpose" DEFAULT 'content_stage' NOT NULL,
	"operation" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'draft' NOT NULL,
	"system_policy_version" text NOT NULL,
	"application_version" text NOT NULL,
	"system_policy_safety_summary" text NOT NULL,
	"task_prompt_template" text NOT NULL,
	"repair_prompt_template" text NOT NULL,
	"variable_allowlist" jsonb NOT NULL,
	"repair_variable_allowlist" jsonb NOT NULL,
	"input_schema_version" text NOT NULL,
	"output_schema_version" text NOT NULL,
	"operation_prompts" jsonb,
	"max_repair_attempts" integer DEFAULT 1 NOT NULL,
	"rendered_prompt_hash" text NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"evaluation_suite_version" text,
	"evaluation_provider_version_id" uuid,
	"evaluation_model_version_id" uuid,
	"evaluation_configuration_hash" text,
	"evaluation_result" jsonb,
	"evaluated_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_prompt_bundle_versions_positive_version" CHECK ("generation_prompt_bundle_versions"."version" > 0),
	CONSTRAINT "generation_prompt_bundle_versions_repair_range" CHECK ("generation_prompt_bundle_versions"."max_repair_attempts" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "generation_provider_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'draft' NOT NULL,
	"display_name" text NOT NULL,
	"protocol" "generation_provider_protocol" NOT NULL,
	"base_url" text NOT NULL,
	"allowed_environments" jsonb NOT NULL,
	"capabilities" jsonb NOT NULL,
	"max_concurrent_calls" integer DEFAULT 4 NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"api_key_hint" text NOT NULL,
	"api_key_encryption_version" integer DEFAULT 1 NOT NULL,
	"api_key_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"validated_at" timestamp with time zone,
	"validated_by_admin_user_id" text,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"archived_at" timestamp with time zone,
	"archived_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_provider_versions_positive_version" CHECK ("generation_provider_versions"."version" > 0),
	CONSTRAINT "generation_provider_versions_max_concurrent_calls" CHECK ("generation_provider_versions"."max_concurrent_calls" between 1 and 32),
	CONSTRAINT "generation_provider_versions_api_key_hint_length" CHECK (length("generation_provider_versions"."api_key_hint") <= 4),
	CONSTRAINT "generation_provider_versions_api_key_encryption_version" CHECK ("generation_provider_versions"."api_key_encryption_version" = 1)
);
--> statement-breakpoint
CREATE TABLE "generation_routing_policy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"environment" "generation_environment" NOT NULL,
	"operation" text NOT NULL,
	"version" integer NOT NULL,
	"status" "generation_governance_version_status" DEFAULT 'draft' NOT NULL,
	"primary_provider_version_id" uuid NOT NULL,
	"primary_model_version_id" uuid NOT NULL,
	"prompt_bundle_version_id" uuid NOT NULL,
	"temperature_basis_points" integer,
	"timeout_ms" integer NOT NULL,
	"max_output_tokens" integer NOT NULL,
	"max_requests" integer NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"configuration_hash" text NOT NULL,
	"validation_status" "generation_governance_validation_status" DEFAULT 'pending' NOT NULL,
	"validation_summary" jsonb,
	"evaluation_suite_version" text,
	"evaluation_result" jsonb,
	"evaluated_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"activated_by_admin_user_id" text,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generation_routing_policy_versions_positive_version" CHECK ("generation_routing_policy_versions"."version" > 0),
	CONSTRAINT "generation_routing_policy_versions_limits" CHECK ("generation_routing_policy_versions"."timeout_ms" between 1000 and 120000 and "generation_routing_policy_versions"."max_output_tokens" > 0 and "generation_routing_policy_versions"."max_requests" between 1 and 8)
);
--> statement-breakpoint
ALTER TABLE "agent_copy_scopes" ADD CONSTRAINT "agent_copy_scopes_current_version_id_agent_copy_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."agent_copy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_copy_scopes" ADD CONSTRAINT "agent_copy_scopes_updated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("updated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_copy_versions" ADD CONSTRAINT "agent_copy_versions_base_version_id_agent_copy_versions_id_fk" FOREIGN KEY ("base_version_id") REFERENCES "public"."agent_copy_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_copy_versions" ADD CONSTRAINT "agent_copy_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_connection_checks" ADD CONSTRAINT "generation_connection_checks_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_connection_checks" ADD CONSTRAINT "generation_connection_checks_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_connection_checks" ADD CONSTRAINT "generation_connection_checks_checked_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("checked_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_validated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("validated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_model_versions" ADD CONSTRAINT "generation_model_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_price_catalog_versions" ADD CONSTRAINT "generation_price_catalog_versions_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_price_catalog_versions" ADD CONSTRAINT "generation_price_catalog_versions_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_price_catalog_versions" ADD CONSTRAINT "generation_price_catalog_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_price_catalog_versions" ADD CONSTRAINT "generation_price_catalog_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_prompt_bundle_versions" ADD CONSTRAINT "generation_prompt_bundle_versions_evaluation_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("evaluation_provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_prompt_bundle_versions" ADD CONSTRAINT "generation_prompt_bundle_versions_evaluation_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("evaluation_model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_prompt_bundle_versions" ADD CONSTRAINT "generation_prompt_bundle_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_prompt_bundle_versions" ADD CONSTRAINT "generation_prompt_bundle_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_versions" ADD CONSTRAINT "generation_provider_versions_validated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("validated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_versions" ADD CONSTRAINT "generation_provider_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_versions" ADD CONSTRAINT "generation_provider_versions_archived_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("archived_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_provider_versions" ADD CONSTRAINT "generation_provider_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_routing_policy_versions" ADD CONSTRAINT "generation_routing_policy_versions_primary_provider_version_id_generation_provider_versions_id_fk" FOREIGN KEY ("primary_provider_version_id") REFERENCES "public"."generation_provider_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_routing_policy_versions" ADD CONSTRAINT "generation_routing_policy_versions_primary_model_version_id_generation_model_versions_id_fk" FOREIGN KEY ("primary_model_version_id") REFERENCES "public"."generation_model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_routing_policy_versions" ADD CONSTRAINT "generation_routing_policy_versions_prompt_bundle_version_id_generation_prompt_bundle_versions_id_fk" FOREIGN KEY ("prompt_bundle_version_id") REFERENCES "public"."generation_prompt_bundle_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_routing_policy_versions" ADD CONSTRAINT "generation_routing_policy_versions_activated_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("activated_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_routing_policy_versions" ADD CONSTRAINT "generation_routing_policy_versions_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_copy_versions_scope_version_idx" ON "agent_copy_versions" USING btree ("scope","version");--> statement-breakpoint
CREATE INDEX "agent_copy_versions_scope_created_idx" ON "agent_copy_versions" USING btree ("scope","created_at");--> statement-breakpoint
CREATE INDEX "generation_connection_checks_provider_checked_idx" ON "generation_connection_checks" USING btree ("provider_version_id","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_model_versions_code_version_idx" ON "generation_model_versions" USING btree ("provider_code","model_code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_model_versions_supplier_version_idx" ON "generation_model_versions" USING btree ("provider_version_id","supplier_model_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_model_versions_one_active_idx" ON "generation_model_versions" USING btree ("provider_code","model_code") WHERE "generation_model_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "generation_model_versions_provider_status_idx" ON "generation_model_versions" USING btree ("provider_version_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_price_catalog_versions_code_version_idx" ON "generation_price_catalog_versions" USING btree ("code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_price_catalog_versions_one_active_idx" ON "generation_price_catalog_versions" USING btree ("provider_version_id","model_version_id","currency") WHERE "generation_price_catalog_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "generation_price_catalog_versions_effective_idx" ON "generation_price_catalog_versions" USING btree ("model_version_id","effective_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_prompt_bundle_versions_code_version_idx" ON "generation_prompt_bundle_versions" USING btree ("code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_prompt_bundle_versions_one_active_idx" ON "generation_prompt_bundle_versions" USING btree ("code") WHERE "generation_prompt_bundle_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "generation_prompt_bundle_versions_operation_status_idx" ON "generation_prompt_bundle_versions" USING btree ("operation","status");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_provider_versions_code_version_idx" ON "generation_provider_versions" USING btree ("code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_provider_versions_one_active_idx" ON "generation_provider_versions" USING btree ("code") WHERE "generation_provider_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "generation_provider_versions_status_created_idx" ON "generation_provider_versions" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_routing_policy_versions_code_version_idx" ON "generation_routing_policy_versions" USING btree ("code","version");--> statement-breakpoint
CREATE UNIQUE INDEX "generation_routing_policy_versions_one_active_idx" ON "generation_routing_policy_versions" USING btree ("environment","operation") WHERE "generation_routing_policy_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "generation_routing_policy_versions_status_created_idx" ON "generation_routing_policy_versions" USING btree ("status","created_at");