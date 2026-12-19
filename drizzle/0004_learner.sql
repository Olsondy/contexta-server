CREATE TYPE "public"."learner_account_status" AS ENUM('active', 'suspended', 'closure_pending', 'closed');--> statement-breakpoint
CREATE TYPE "public"."learner_action_token_purpose" AS ENUM('closure_reauth', 'closure_cancel');--> statement-breakpoint
CREATE TYPE "public"."learner_client_channel" AS ENUM('wechat', 'qq');--> statement-breakpoint
CREATE TYPE "public"."learner_client_platform" AS ENUM('ios', 'android', 'windows', 'macos', 'linux', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."learner_client_runtime" AS ENUM('device', 'devtools');--> statement-breakpoint
CREATE TYPE "public"."learner_closure_prior_status" AS ENUM('active', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."learner_closure_request_status" AS ENUM('pending', 'finalizing', 'cancelled', 'completed');--> statement-breakpoint
CREATE TYPE "public"."learner_external_identity_provider" AS ENUM('wechat', 'qq', 'phone');--> statement-breakpoint
CREATE TYPE "public"."learner_identity_event_actor" AS ENUM('learner', 'admin', 'system');--> statement-breakpoint
CREATE TYPE "public"."learner_oauth_purpose" AS ENUM('login', 'account_closure');--> statement-breakpoint
CREATE TYPE "public"."learner_oauth_transaction_status" AS ENUM('pending', 'processing', 'completed');--> statement-breakpoint
CREATE TYPE "public"."learning_event_type" AS ENUM('answer', 'reveal', 'skip', 'complete');--> statement-breakpoint
CREATE TYPE "public"."learning_question_state" AS ENUM('pending', 'answered_correct', 'answered_incorrect', 'revealed');--> statement-breakpoint
CREATE TYPE "public"."learning_training_purpose" AS ENUM('practice', 'review');--> statement-breakpoint
CREATE TYPE "public"."learning_training_session_status" AS ENUM('in_progress', 'completed', 'superseded', 'revoked');--> statement-breakpoint
CREATE TABLE "learner_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"token_digest" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "learner_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "learner_account_status" DEFAULT 'active' NOT NULL,
	"goal_onboarding" text DEFAULT 'exempt' NOT NULL,
	"security_version" integer DEFAULT 1 NOT NULL,
	"last_authenticated_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"closure_pending_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"acquisition_scene" integer,
	"acquisition_channel" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learner_accounts_security_version_positive" CHECK ("learner_accounts"."security_version" > 0),
	CONSTRAINT "learner_accounts_acquisition_scene_range" CHECK ("learner_accounts"."acquisition_scene" is null or "learner_accounts"."acquisition_scene" between 1 and 99999),
	CONSTRAINT "learner_accounts_acquisition_channel_shape" CHECK ("learner_accounts"."acquisition_channel" is null or "learner_accounts"."acquisition_channel" ~ '^[a-z0-9-]{1,32}$')
);
--> statement-breakpoint
CREATE TABLE "learner_action_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"purpose" "learner_action_token_purpose" NOT NULL,
	"closure_request_id" uuid,
	"channel" "learner_client_channel",
	"token_digest" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learner_action_tokens_purpose_shape" CHECK ((
        "learner_action_tokens"."purpose" = 'closure_reauth'
        and "learner_action_tokens"."closure_request_id" is null
        and "learner_action_tokens"."channel" is null
      ) or (
        "learner_action_tokens"."purpose" = 'closure_cancel'
        and "learner_action_tokens"."closure_request_id" is not null
        and "learner_action_tokens"."channel" is not null
      ))
);
--> statement-breakpoint
CREATE TABLE "learner_anonymous_closure_facts" (
	"tombstone_account_id" uuid PRIMARY KEY NOT NULL,
	"closure_request_id" uuid NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learner_anonymous_closure_facts_closure_request_id_unique" UNIQUE("closure_request_id")
);
--> statement-breakpoint
CREATE TABLE "learner_client_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"channel" "learner_client_channel" NOT NULL,
	"client_instance_id" text,
	"client_runtime" "learner_client_runtime",
	"client_platform" "learner_client_platform",
	"client_version" text,
	"network_country" text,
	"network_province" text,
	"network_city" text,
	"family_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"security_version" integer NOT NULL,
	"current_refresh_token_digest" text,
	"refresh_rotation" integer DEFAULT 0 NOT NULL,
	"refresh_idle_expires_at" timestamp with time zone,
	"refresh_absolute_expires_at" timestamp with time zone,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason_code" text,
	CONSTRAINT "learner_client_sessions_security_version_positive" CHECK ("learner_client_sessions"."security_version" > 0),
	CONSTRAINT "learner_client_sessions_refresh_rotation_nonnegative" CHECK ("learner_client_sessions"."refresh_rotation" >= 0),
	CONSTRAINT "learner_client_sessions_refresh_shape" CHECK ((
        "learner_client_sessions"."channel" = 'wechat'
        and "learner_client_sessions"."current_refresh_token_digest" is null
        and "learner_client_sessions"."refresh_idle_expires_at" is null
        and "learner_client_sessions"."refresh_absolute_expires_at" is null
      ) or (
        "learner_client_sessions"."channel" = 'qq'
        and "learner_client_sessions"."current_refresh_token_digest" is not null
        and "learner_client_sessions"."refresh_idle_expires_at" is not null
        and "learner_client_sessions"."refresh_absolute_expires_at" is not null
      )),
	CONSTRAINT "learner_client_sessions_client_shape" CHECK ((
        "learner_client_sessions"."client_instance_id" is null
        and "learner_client_sessions"."client_runtime" is null
        and "learner_client_sessions"."client_platform" is null
        and "learner_client_sessions"."client_version" is null
      ) or (
        "learner_client_sessions"."client_instance_id" is not null
        and "learner_client_sessions"."client_runtime" is not null
        and "learner_client_sessions"."client_platform" is not null
        and "learner_client_sessions"."client_version" is not null
        and length(trim("learner_client_sessions"."client_version")) > 0
      ))
);
--> statement-breakpoint
CREATE TABLE "learner_closure_participant_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"closure_request_id" uuid NOT NULL,
	"participant_key" text NOT NULL,
	"completed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_failure_code" text,
	CONSTRAINT "learner_closure_participants_key_not_blank" CHECK (length(trim("learner_closure_participant_states"."participant_key")) > 0),
	CONSTRAINT "learner_closure_participants_attempts_nonnegative" CHECK ("learner_closure_participant_states"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "learner_closure_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"prior_status" "learner_closure_prior_status" NOT NULL,
	"status" "learner_closure_request_status" DEFAULT 'pending' NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"finalization_available_at" timestamp with time zone NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finalizing_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_failure_code" text,
	CONSTRAINT "learner_closure_requests_attempts_nonnegative" CHECK ("learner_closure_requests"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "learner_custom_avatars" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"storage_backend" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"object_deleted_at" timestamp with time zone,
	CONSTRAINT "learner_custom_avatars_sha256_check" CHECK ("learner_custom_avatars"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "learner_custom_avatars_byte_size_check" CHECK ("learner_custom_avatars"."byte_size" > 0),
	CONSTRAINT "learner_custom_avatars_deleted_after_superseded" CHECK ("learner_custom_avatars"."object_deleted_at" is null or "learner_custom_avatars"."superseded_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "learner_external_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"provider" "learner_external_identity_provider" NOT NULL,
	"provider_app_id" text NOT NULL,
	"provider_subject_digest" text NOT NULL,
	"protected_subject" text,
	"subject_hint" text,
	"active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"inactive_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learner_external_identities_app_id_not_blank" CHECK (length(trim("learner_external_identities"."provider_app_id")) > 0),
	CONSTRAINT "learner_external_identities_digest_not_blank" CHECK (length(trim("learner_external_identities"."provider_subject_digest")) > 0),
	CONSTRAINT "learner_external_identities_phone_shape" CHECK ((
        "learner_external_identities"."provider" = 'phone'
        and "learner_external_identities"."protected_subject" is not null
        and "learner_external_identities"."subject_hint" is not null
      ) or (
        "learner_external_identities"."provider" <> 'phone'
        and "learner_external_identities"."protected_subject" is null
        and "learner_external_identities"."subject_hint" is null
      ))
);
--> statement-breakpoint
CREATE TABLE "learner_handoff_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"purpose" "learner_oauth_purpose" NOT NULL,
	"code_digest" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learner_idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"key_digest" text NOT NULL,
	"request_digest" text NOT NULL,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learner_identity_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"actor" "learner_identity_event_actor" NOT NULL,
	"actor_admin_user_id" text,
	"action" text NOT NULL,
	"session_id" uuid,
	"internal_reason" text,
	"request_id" text,
	"ip_address" "inet",
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retain_until" timestamp with time zone NOT NULL,
	CONSTRAINT "learner_identity_events_action_not_blank" CHECK (length(trim("learner_identity_events"."action")) > 0),
	CONSTRAINT "learner_identity_events_actor_shape" CHECK ((
        "learner_identity_events"."actor" = 'admin' and "learner_identity_events"."actor_admin_user_id" is not null
      ) or (
        "learner_identity_events"."actor" <> 'admin' and "learner_identity_events"."actor_admin_user_id" is null
      ))
);
--> statement-breakpoint
CREATE TABLE "learner_oauth_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" "learner_oauth_purpose" NOT NULL,
	"account_id" uuid,
	"state_digest" text NOT NULL,
	"code_challenge" text NOT NULL,
	"callback_context" text NOT NULL,
	"status" "learner_oauth_transaction_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learner_oauth_transactions_challenge_shape" CHECK ("learner_oauth_transactions"."code_challenge" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "learner_oauth_transactions_closure_account_check" CHECK ("learner_oauth_transactions"."purpose" = 'login' or "learner_oauth_transactions"."account_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "learner_profiles" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"nickname" text NOT NULL,
	"avatar_preset_id" text NOT NULL,
	"custom_avatar_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learner_profiles_nickname_not_blank" CHECK (length(trim("learner_profiles"."nickname")) > 0),
	CONSTRAINT "learner_profiles_avatar_preset_id_check" CHECK ("learner_profiles"."avatar_preset_id" in ('anonymous-avatar-01', 'anonymous-avatar-02', 'anonymous-avatar-03', 'anonymous-avatar-04', 'anonymous-avatar-05', 'anonymous-avatar-06', 'anonymous-avatar-07', 'anonymous-avatar-08', 'anonymous-avatar-09', 'anonymous-avatar-10', 'anonymous-avatar-11', 'anonymous-avatar-12', 'anonymous-avatar-13', 'anonymous-avatar-14', 'anonymous-avatar-15', 'anonymous-avatar-16', 'anonymous-avatar-17', 'anonymous-avatar-18', 'anonymous-avatar-19', 'anonymous-avatar-20'))
);
--> statement-breakpoint
CREATE TABLE "learner_refresh_token_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"token_digest" text NOT NULL,
	"replacement_rotation" integer NOT NULL,
	"replaced_at" timestamp with time zone NOT NULL,
	"grace_expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learner_refresh_token_history_replacement_rotation_positive" CHECK ("learner_refresh_token_history"."replacement_rotation" > 0)
);
--> statement-breakpoint
CREATE TABLE "learning_bookmarks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"context_wordbook_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_current_wordbooks" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_daily_word_completions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"activity_date" date NOT NULL,
	"completed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"anonymous_subject_id" uuid,
	"session_id" uuid NOT NULL,
	"question_id" uuid,
	"type" "learning_event_type" NOT NULL,
	"client_event_id" uuid,
	"answer" jsonb,
	"correct" boolean,
	"reward_outcome" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_events_subject_shape" CHECK (("learning_events"."account_id" is not null) <> ("learning_events"."anonymous_subject_id" is not null)),
	CONSTRAINT "learning_events_payload_shape" CHECK (("learning_events"."type" = 'answer' and "learning_events"."question_id" is not null and "learning_events"."answer" is not null and "learning_events"."correct" is not null and "learning_events"."client_event_id" is not null) or ("learning_events"."type" in ('reveal', 'skip') and "learning_events"."question_id" is not null and "learning_events"."answer" is null and "learning_events"."correct" is null and "learning_events"."client_event_id" is not null) or ("learning_events"."type" = 'complete' and "learning_events"."question_id" is null and "learning_events"."answer" is null and "learning_events"."correct" is null and "learning_events"."client_event_id" is null))
);
--> statement-breakpoint
CREATE TABLE "learning_idempotency_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"command" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_needs_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_session_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"state" "learning_question_state" DEFAULT 'pending' NOT NULL,
	"selected_answer" jsonb,
	"correct" boolean,
	"deferred_at" timestamp with time zone,
	"handled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_session_questions_position_positive" CHECK ("learning_session_questions"."position" > 0),
	CONSTRAINT "learning_session_questions_state_shape" CHECK (("learning_session_questions"."state" = 'pending' and "learning_session_questions"."handled_at" is null and "learning_session_questions"."correct" is null) or ("learning_session_questions"."state" = 'revealed' and "learning_session_questions"."handled_at" is not null and "learning_session_questions"."correct" is null) or ("learning_session_questions"."state" in ('answered_correct', 'answered_incorrect') and "learning_session_questions"."handled_at" is not null and "learning_session_questions"."correct" is not null))
);
--> statement-breakpoint
CREATE TABLE "learning_training_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"anonymous_subject_id" uuid,
	"environment" "generation_environment" NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"release_item_id" uuid NOT NULL,
	"word_revision_id" uuid NOT NULL,
	"snapshot_schema_version" text NOT NULL,
	"snapshot_hash" text NOT NULL,
	"content_snapshot" jsonb NOT NULL,
	"purpose" "learning_training_purpose" DEFAULT 'practice' NOT NULL,
	"question_count" integer NOT NULL,
	"status" "learning_training_session_status" DEFAULT 'in_progress' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"completed_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_sessions_version_positive" CHECK ("learning_training_sessions"."version" > 0),
	CONSTRAINT "learning_sessions_question_count_positive" CHECK ("learning_training_sessions"."question_count" > 0),
	CONSTRAINT "learning_sessions_subject_shape" CHECK (("learning_training_sessions"."account_id" is not null) <> ("learning_training_sessions"."anonymous_subject_id" is not null)),
	CONSTRAINT "learning_sessions_snapshot_shape" CHECK ("learning_training_sessions"."snapshot_schema_version" in ('release-content-snapshot.v1', 'release-content-snapshot.v2', 'release-content-snapshot.v3') and length(trim("learning_training_sessions"."snapshot_hash")) > 0),
	CONSTRAINT "learning_sessions_terminal_shape" CHECK ((
        "learning_training_sessions"."status" = 'in_progress'
        and "learning_training_sessions"."completed_at" is null
        and "learning_training_sessions"."superseded_at" is null
        and "learning_training_sessions"."revoked_at" is null
      ) or (
        "learning_training_sessions"."status" = 'completed'
        and "learning_training_sessions"."completed_at" is not null
        and "learning_training_sessions"."superseded_at" is null
        and "learning_training_sessions"."revoked_at" is null
      ) or (
        "learning_training_sessions"."status" = 'superseded'
        and "learning_training_sessions"."completed_at" is null
        and "learning_training_sessions"."superseded_at" is not null
        and "learning_training_sessions"."revoked_at" is null
      ) or (
        "learning_training_sessions"."status" = 'revoked'
        and "learning_training_sessions"."completed_at" is null
        and "learning_training_sessions"."superseded_at" is null
        and "learning_training_sessions"."revoked_at" is not null
      ))
);
--> statement-breakpoint
CREATE TABLE "learning_word_completions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"latest_word_revision_id" uuid NOT NULL,
	"first_completed_at" timestamp with time zone NOT NULL,
	"latest_completed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "learner_access_tokens" ADD CONSTRAINT "learner_access_tokens_session_id_learner_client_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learner_client_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_action_tokens" ADD CONSTRAINT "learner_action_tokens_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_action_tokens" ADD CONSTRAINT "learner_action_tokens_closure_request_id_learner_closure_requests_id_fk" FOREIGN KEY ("closure_request_id") REFERENCES "public"."learner_closure_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_anonymous_closure_facts" ADD CONSTRAINT "learner_anonymous_closure_facts_tombstone_account_id_learner_accounts_id_fk" FOREIGN KEY ("tombstone_account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_anonymous_closure_facts" ADD CONSTRAINT "learner_anonymous_closure_facts_closure_request_id_learner_closure_requests_id_fk" FOREIGN KEY ("closure_request_id") REFERENCES "public"."learner_closure_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_client_sessions" ADD CONSTRAINT "learner_client_sessions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_closure_participant_states" ADD CONSTRAINT "learner_closure_participant_states_closure_request_id_learner_closure_requests_id_fk" FOREIGN KEY ("closure_request_id") REFERENCES "public"."learner_closure_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_closure_requests" ADD CONSTRAINT "learner_closure_requests_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_custom_avatars" ADD CONSTRAINT "learner_custom_avatars_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_external_identities" ADD CONSTRAINT "learner_external_identities_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_handoff_codes" ADD CONSTRAINT "learner_handoff_codes_transaction_id_learner_oauth_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."learner_oauth_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_handoff_codes" ADD CONSTRAINT "learner_handoff_codes_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_idempotency_keys" ADD CONSTRAINT "learner_idempotency_keys_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_identity_events" ADD CONSTRAINT "learner_identity_events_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_identity_events" ADD CONSTRAINT "learner_identity_events_actor_admin_user_id_admin_users_id_fk" FOREIGN KEY ("actor_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_identity_events" ADD CONSTRAINT "learner_identity_events_session_id_learner_client_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learner_client_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_oauth_transactions" ADD CONSTRAINT "learner_oauth_transactions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_profiles" ADD CONSTRAINT "learner_profiles_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learner_refresh_token_history" ADD CONSTRAINT "learner_refresh_token_history_session_id_learner_client_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learner_client_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_bookmarks" ADD CONSTRAINT "learning_bookmarks_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_bookmarks" ADD CONSTRAINT "learning_bookmarks_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_bookmarks" ADD CONSTRAINT "learning_bookmarks_context_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("context_wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_current_wordbooks" ADD CONSTRAINT "learning_current_wordbooks_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_current_wordbooks" ADD CONSTRAINT "learning_current_wordbooks_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_word_completions" ADD CONSTRAINT "learning_daily_word_completions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_word_completions" ADD CONSTRAINT "learning_daily_word_completions_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_word_completions" ADD CONSTRAINT "learning_daily_word_completions_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_events" ADD CONSTRAINT "learning_events_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_events" ADD CONSTRAINT "learning_events_session_id_learning_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_training_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_idempotency_records" ADD CONSTRAINT "learning_idempotency_records_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_needs_review" ADD CONSTRAINT "learning_needs_review_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_needs_review" ADD CONSTRAINT "learning_needs_review_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_needs_review" ADD CONSTRAINT "learning_needs_review_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_needs_review" ADD CONSTRAINT "learning_needs_review_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_session_questions" ADD CONSTRAINT "learning_session_questions_session_id_learning_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_training_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_release_id_wordbook_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."wordbook_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_release_item_id_wordbook_release_items_id_fk" FOREIGN KEY ("release_item_id") REFERENCES "public"."wordbook_release_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_training_sessions" ADD CONSTRAINT "learning_training_sessions_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_word_completions" ADD CONSTRAINT "learning_word_completions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_word_completions" ADD CONSTRAINT "learning_word_completions_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_word_completions" ADD CONSTRAINT "learning_word_completions_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_word_completions" ADD CONSTRAINT "learning_word_completions_latest_word_revision_id_word_revisions_id_fk" FOREIGN KEY ("latest_word_revision_id") REFERENCES "public"."word_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learner_access_tokens_digest_idx" ON "learner_access_tokens" USING btree ("token_digest");--> statement-breakpoint
CREATE INDEX "learner_access_tokens_session_expiry_idx" ON "learner_access_tokens" USING btree ("session_id","expires_at");--> statement-breakpoint
CREATE INDEX "learner_accounts_status_created_idx" ON "learner_accounts" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "learner_accounts_created_idx" ON "learner_accounts" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_action_tokens_digest_idx" ON "learner_action_tokens" USING btree ("token_digest");--> statement-breakpoint
CREATE INDEX "learner_action_tokens_account_purpose_idx" ON "learner_action_tokens" USING btree ("account_id","purpose");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_client_sessions_family_idx" ON "learner_client_sessions" USING btree ("family_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_client_sessions_current_refresh_idx" ON "learner_client_sessions" USING btree ("current_refresh_token_digest") WHERE "learner_client_sessions"."current_refresh_token_digest" is not null;--> statement-breakpoint
CREATE INDEX "learner_client_sessions_account_active_idx" ON "learner_client_sessions" USING btree ("account_id","revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_client_sessions_active_instance_idx" ON "learner_client_sessions" USING btree ("account_id","channel","client_instance_id") WHERE "learner_client_sessions"."client_instance_id" is not null and "learner_client_sessions"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "learner_closure_participants_request_key_idx" ON "learner_closure_participant_states" USING btree ("closure_request_id","participant_key");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_closure_requests_pending_account_idx" ON "learner_closure_requests" USING btree ("account_id") WHERE "learner_closure_requests"."status" in ('pending', 'finalizing');--> statement-breakpoint
CREATE INDEX "learner_closure_requests_due_idx" ON "learner_closure_requests" USING btree ("status","finalization_available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_custom_avatars_account_id_id_idx" ON "learner_custom_avatars" USING btree ("account_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_custom_avatars_object_key_idx" ON "learner_custom_avatars" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "learner_custom_avatars_account_created_idx" ON "learner_custom_avatars" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "learner_custom_avatars_purge_idx" ON "learner_custom_avatars" USING btree ("superseded_at") WHERE "learner_custom_avatars"."superseded_at" is not null and "learner_custom_avatars"."object_deleted_at" is null;--> statement-breakpoint
ALTER TABLE "learner_profiles" ADD CONSTRAINT "learner_profiles_custom_avatar_fk" FOREIGN KEY ("account_id","custom_avatar_id") REFERENCES "public"."learner_custom_avatars"("account_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learner_external_identities_active_subject_idx" ON "learner_external_identities" USING btree ("provider","provider_app_id","provider_subject_digest") WHERE "learner_external_identities"."inactive_at" is null;--> statement-breakpoint
CREATE INDEX "learner_external_identities_account_active_idx" ON "learner_external_identities" USING btree ("account_id","inactive_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_handoff_codes_transaction_idx" ON "learner_handoff_codes" USING btree ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_handoff_codes_digest_idx" ON "learner_handoff_codes" USING btree ("code_digest");--> statement-breakpoint
CREATE INDEX "learner_handoff_codes_expiry_idx" ON "learner_handoff_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_idempotency_keys_account_operation_key_idx" ON "learner_idempotency_keys" USING btree ("account_id","operation","key_digest");--> statement-breakpoint
CREATE INDEX "learner_idempotency_keys_expiry_idx" ON "learner_idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "learner_identity_events_account_occurred_idx" ON "learner_identity_events" USING btree ("account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "learner_identity_events_retention_idx" ON "learner_identity_events" USING btree ("retain_until");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_oauth_transactions_state_idx" ON "learner_oauth_transactions" USING btree ("state_digest");--> statement-breakpoint
CREATE INDEX "learner_oauth_transactions_expiry_status_idx" ON "learner_oauth_transactions" USING btree ("expires_at","status");--> statement-breakpoint
CREATE UNIQUE INDEX "learner_refresh_token_history_digest_idx" ON "learner_refresh_token_history" USING btree ("token_digest");--> statement-breakpoint
CREATE INDEX "learner_refresh_token_history_session_idx" ON "learner_refresh_token_history" USING btree ("session_id","replaced_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_bookmarks_account_word_idx" ON "learning_bookmarks" USING btree ("account_id","word_id");--> statement-breakpoint
CREATE INDEX "learning_bookmarks_account_updated_idx" ON "learning_bookmarks" USING btree ("account_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_daily_word_completions_scope_idx" ON "learning_daily_word_completions" USING btree ("account_id","wordbook_id","word_id","activity_date");--> statement-breakpoint
CREATE INDEX "learning_daily_word_completions_account_book_date_idx" ON "learning_daily_word_completions" USING btree ("account_id","wordbook_id","activity_date");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_events_account_client_event_idx" ON "learning_events" USING btree ("account_id","client_event_id") WHERE "learning_events"."account_id" is not null and "learning_events"."client_event_id" is not null;--> statement-breakpoint
CREATE INDEX "learning_events_session_occurred_idx" ON "learning_events" USING btree ("session_id","occurred_at");--> statement-breakpoint
CREATE INDEX "learning_events_account_occurred_idx" ON "learning_events" USING btree ("account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "learning_events_account_handled_question_idx" ON "learning_events" USING btree ("account_id","question_id") WHERE "learning_events"."type" in ('answer', 'reveal');--> statement-breakpoint
CREATE UNIQUE INDEX "learning_idempotency_account_command_key_idx" ON "learning_idempotency_records" USING btree ("account_id","command","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_idempotency_expiry_idx" ON "learning_idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_needs_review_scope_idx" ON "learning_needs_review" USING btree ("account_id","wordbook_id","word_id","word_revision_id","question_id");--> statement-breakpoint
CREATE INDEX "learning_needs_review_account_book_word_idx" ON "learning_needs_review" USING btree ("account_id","wordbook_id","word_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_session_questions_session_question_idx" ON "learning_session_questions" USING btree ("session_id","question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_session_questions_session_position_idx" ON "learning_session_questions" USING btree ("session_id","position");--> statement-breakpoint
CREATE INDEX "learning_session_questions_session_state_idx" ON "learning_session_questions" USING btree ("session_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_sessions_active_account_book_word_idx" ON "learning_training_sessions" USING btree ("account_id","wordbook_id","word_id") WHERE "learning_training_sessions"."status" = 'in_progress';--> statement-breakpoint
CREATE INDEX "learning_sessions_account_status_updated_idx" ON "learning_training_sessions" USING btree ("account_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "learning_sessions_release_status_idx" ON "learning_training_sessions" USING btree ("release_id","status");--> statement-breakpoint
CREATE INDEX "learning_sessions_revision_status_idx" ON "learning_training_sessions" USING btree ("word_revision_id","status");--> statement-breakpoint
CREATE INDEX "learning_sessions_snapshot_gin_idx" ON "learning_training_sessions" USING gin ("content_snapshot");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_word_completions_scope_idx" ON "learning_word_completions" USING btree ("account_id","wordbook_id","word_id");--> statement-breakpoint
CREATE INDEX "learning_word_completions_account_latest_idx" ON "learning_word_completions" USING btree ("account_id","latest_completed_at");
--> statement-breakpoint
CREATE INDEX "learning_events_handled_occurred_idx" ON "learning_events" USING btree ("occurred_at") WHERE "learning_events"."type" in ('answer', 'reveal');
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learner_identity_event_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  table_owner name;
BEGIN
  SELECT pg_get_userbyid(relowner)
  INTO table_owner
  FROM pg_catalog.pg_class
  WHERE oid = TG_RELID;

  IF current_user <> table_owner THEN
    RAISE EXCEPTION 'learner_identity_events are append-only'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learner_identity_event_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "learner_identity_events_prevent_update"
BEFORE UPDATE ON "public"."learner_identity_events"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learner_identity_event_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learner_identity_events_prevent_delete"
BEFORE DELETE ON "public"."learner_identity_events"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learner_identity_event_mutation"();
--> statement-breakpoint
CREATE FUNCTION "public"."finalize_learner_identity_closure"(
  target_request_id uuid,
  target_closed_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  target_account_id uuid;
  request_status public.learner_closure_request_status;
BEGIN
  SELECT account_id, status
  INTO target_account_id, request_status
  FROM public.learner_closure_requests
  WHERE id = target_request_id
  FOR UPDATE;

  IF target_account_id IS NULL THEN
    RETURN false;
  END IF;

  IF request_status = 'completed' THEN
    RETURN true;
  END IF;

  IF request_status <> 'finalizing' THEN
    RETURN false;
  END IF;

  PERFORM id
  FROM public.learner_accounts
  WHERE id = target_account_id
    AND status = 'closure_pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.learner_closure_participant_states
    WHERE closure_request_id = target_request_id
      AND participant_key = 'learner-identity'
  ) OR EXISTS (
    SELECT 1
    FROM public.learner_closure_participant_states
    WHERE closure_request_id = target_request_id
      AND participant_key <> 'learner-identity'
      AND completed_at IS NULL
  ) THEN
    RETURN false;
  END IF;

  DELETE FROM public.learner_identity_events
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_action_tokens
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_oauth_transactions
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_idempotency_keys
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_client_sessions
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_external_identities
  WHERE account_id = target_account_id;

  DELETE FROM public.learner_profiles
  WHERE account_id = target_account_id;

  UPDATE public.learner_accounts
  SET status = 'closed',
      security_version = security_version + 1,
      last_authenticated_at = NULL,
      suspended_at = NULL,
      closure_pending_at = NULL,
      closed_at = target_closed_at,
      updated_at = target_closed_at
  WHERE id = target_account_id;

  INSERT INTO public.learner_anonymous_closure_facts (
    tombstone_account_id,
    closure_request_id,
    closed_at
  ) VALUES (
    target_account_id,
    target_request_id,
    target_closed_at
  )
  ON CONFLICT (closure_request_id) DO NOTHING;

  UPDATE public.learner_closure_participant_states
  SET completed_at = COALESCE(completed_at, target_closed_at),
      attempts = attempts + CASE WHEN completed_at IS NULL THEN 1 ELSE 0 END,
      last_failure_code = NULL
  WHERE closure_request_id = target_request_id
    AND participant_key = 'learner-identity';

  UPDATE public.learner_closure_requests
  SET status = 'completed',
      completed_at = target_closed_at,
      finalizing_at = NULL,
      last_failure_code = NULL
  WHERE id = target_request_id;

  RETURN true;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."finalize_learner_identity_closure"(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION "public"."prune_learner_identity_records"(retention_cutoff timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  affected_count integer;
  deleted_count integer := 0;
  identity_cutoff timestamptz := retention_cutoff - interval '180 days';
BEGIN
  DELETE FROM public.learner_identity_events
  WHERE retain_until <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_idempotency_keys
  WHERE expires_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_handoff_codes
  WHERE expires_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_action_tokens
  WHERE expires_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_oauth_transactions
  WHERE expires_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_access_tokens
  WHERE expires_at <= retention_cutoff
     OR revoked_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_refresh_token_history
  WHERE grace_expires_at <= retention_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_client_sessions AS sessions
  WHERE (
      sessions.revoked_at IS NOT NULL
      AND sessions.revoked_at <= identity_cutoff
    ) OR (
      sessions.last_used_at <= identity_cutoff
      AND NOT EXISTS (
        SELECT 1
        FROM public.learner_access_tokens AS access_tokens
        WHERE access_tokens.session_id = sessions.id
          AND access_tokens.revoked_at IS NULL
          AND access_tokens.expires_at > retention_cutoff
      )
    );
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_external_identities
  WHERE inactive_at IS NOT NULL
    AND inactive_at <= identity_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  DELETE FROM public.learner_closure_requests
  WHERE status = 'cancelled'
    AND cancelled_at <= identity_cutoff;
  GET DIAGNOSTICS affected_count = ROW_COUNT;
  deleted_count := deleted_count + affected_count;

  RETURN deleted_count;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prune_learner_identity_records"(timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learning_session_snapshot_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  table_owner name;
BEGIN
  SELECT pg_get_userbyid(relowner)
  INTO table_owner
  FROM pg_catalog.pg_class
  WHERE oid = TG_RELID;

  IF current_user = table_owner THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.environment IS DISTINCT FROM NEW.environment
    OR OLD.wordbook_id IS DISTINCT FROM NEW.wordbook_id
    OR OLD.word_id IS DISTINCT FROM NEW.word_id
    OR OLD.release_id IS DISTINCT FROM NEW.release_id
    OR OLD.release_item_id IS DISTINCT FROM NEW.release_item_id
    OR OLD.word_revision_id IS DISTINCT FROM NEW.word_revision_id
    OR OLD.snapshot_schema_version IS DISTINCT FROM NEW.snapshot_schema_version
    OR OLD.snapshot_hash IS DISTINCT FROM NEW.snapshot_hash
    OR OLD.content_snapshot IS DISTINCT FROM NEW.content_snapshot
    OR OLD.purpose IS DISTINCT FROM NEW.purpose
    OR OLD.question_count IS DISTINCT FROM NEW.question_count
  THEN
    RAISE EXCEPTION 'learning training session snapshot is immutable'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learning_session_snapshot_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "learning_sessions_prevent_snapshot_update"
BEFORE UPDATE ON "public"."learning_training_sessions"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learning_session_snapshot_mutation"();
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learning_question_identity_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.session_id IS DISTINCT FROM NEW.session_id
    OR OLD.question_id IS DISTINCT FROM NEW.question_id
    OR OLD.position IS DISTINCT FROM NEW.position
  THEN
    RAISE EXCEPTION 'learning session question identity is immutable'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learning_question_identity_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "learning_questions_prevent_identity_update"
BEFORE UPDATE ON "public"."learning_session_questions"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learning_question_identity_mutation"();
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learning_event_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  table_owner name;
BEGIN
  SELECT pg_get_userbyid(relowner)
  INTO table_owner
  FROM pg_catalog.pg_class
  WHERE oid = TG_RELID;

  IF current_user = table_owner THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
    AND OLD.account_id IS NOT NULL
    AND NEW.account_id IS NULL
    AND NEW.anonymous_subject_id IS NOT NULL
    AND (to_jsonb(OLD) - 'account_id' - 'anonymous_subject_id') =
        (to_jsonb(NEW) - 'account_id' - 'anonymous_subject_id')
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'learning events are append-only'
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learning_event_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "learning_events_prevent_update"
BEFORE UPDATE ON "public"."learning_events"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learning_event_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_events_prevent_delete"
BEFORE DELETE ON "public"."learning_events"
FOR EACH ROW
EXECUTE FUNCTION "public"."prevent_learning_event_mutation"();
--> statement-breakpoint
DO $$
DECLARE
  application_role name := regexp_replace(current_user, '_migrator$', '_app');
BEGIN
  IF application_role = current_user
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = application_role)
  THEN
    RAISE EXCEPTION 'cannot resolve application role from migration role %', current_user;
  END IF;

  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION public.finalize_learner_identity_closure(uuid, timestamptz) TO %I',
    application_role
  );
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION public.prune_learner_identity_records(timestamptz) TO %I',
    application_role
  );
END;
$$;
