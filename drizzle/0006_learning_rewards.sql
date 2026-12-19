CREATE TABLE "learning_account_levels" (
	"level" integer PRIMARY KEY NOT NULL,
	"minimum_xp" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_account_levels_range" CHECK ("learning_account_levels"."level" between 1 and 30),
	CONSTRAINT "learning_account_levels_xp_nonnegative" CHECK ("learning_account_levels"."minimum_xp" >= 0),
	CONSTRAINT "learning_account_levels_start_zero" CHECK ("learning_account_levels"."level" <> 1 or "learning_account_levels"."minimum_xp" = 0)
);
--> statement-breakpoint
CREATE TABLE "learning_appearances" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"price_points" integer NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_appearances_kind" CHECK ("learning_appearances"."kind" in ('color', 'accessory', 'pet')),
	CONSTRAINT "learning_appearances_price_nonnegative" CHECK ("learning_appearances"."price_points" >= 0)
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_catalog" (
	"buddy_id" text PRIMARY KEY NOT NULL,
	"price_points" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_buddy_catalog_price_positive" CHECK ("learning_buddy_catalog"."price_points" > 0)
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_form_levels" (
	"buddy_id" text NOT NULL,
	"form_id" text NOT NULL,
	"required_level" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_buddy_form_levels_buddy_id_form_id_pk" PRIMARY KEY("buddy_id","form_id")
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_form_names" (
	"buddy_id" text NOT NULL,
	"form_id" text NOT NULL,
	"name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_buddy_form_names_buddy_id_form_id_pk" PRIMARY KEY("buddy_id","form_id"),
	CONSTRAINT "learning_buddy_form_names_length" CHECK (char_length("learning_buddy_form_names"."name") between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_form_unlocks" (
	"account_id" uuid NOT NULL,
	"buddy_id" text NOT NULL,
	"form_id" text NOT NULL,
	"unlocked_at" timestamp with time zone NOT NULL,
	"account_level" integer NOT NULL,
	"xp_total" integer NOT NULL,
	CONSTRAINT "learning_buddy_form_unlocks_account_id_buddy_id_form_id_pk" PRIMARY KEY("account_id","buddy_id","form_id"),
	CONSTRAINT "learning_buddy_form_unlocks_level_positive" CHECK ("learning_buddy_form_unlocks"."account_level" > 0),
	CONSTRAINT "learning_buddy_form_unlocks_xp_nonnegative" CHECK ("learning_buddy_form_unlocks"."xp_total" >= 0),
	CONSTRAINT "learning_buddy_form_unlocks_advanced" CHECK ("learning_buddy_form_unlocks"."form_id" <> 'base' and "learning_buddy_form_unlocks"."form_id" ~ '^[a-z0-9-]+$')
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_names" (
	"buddy_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_buddy_names_length" CHECK (char_length("learning_buddy_names"."name") between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_ownership" (
	"account_id" uuid NOT NULL,
	"buddy_id" text NOT NULL,
	"acquisition" text NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"selected_form_id" text DEFAULT 'base' NOT NULL,
	CONSTRAINT "learning_buddy_ownership_account_id_buddy_id_pk" PRIMARY KEY("account_id","buddy_id"),
	CONSTRAINT "learning_buddy_ownership_acquisition" CHECK ("learning_buddy_ownership"."acquisition" in ('free', 'points')),
	CONSTRAINT "learning_buddy_ownership_form_id" CHECK ("learning_buddy_ownership"."selected_form_id" ~ '^[a-z0-9-]+$')
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"anonymous_subject_id" uuid,
	"buddy_id" text NOT NULL,
	"points_spent" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"redeemed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_buddy_redemptions_subject_shape" CHECK (("learning_buddy_redemptions"."account_id" is not null) <> ("learning_buddy_redemptions"."anonymous_subject_id" is not null)),
	CONSTRAINT "learning_buddy_redemptions_points_positive" CHECK ("learning_buddy_redemptions"."points_spent" > 0)
);
--> statement-breakpoint
CREATE TABLE "learning_buddy_selections" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"current_buddy_id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_companions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"equipped_color_id" text,
	"equipped_accessory_id" text,
	"equipped_pet_id" text,
	"equipped_hat_id" text,
	"equipped_scarf_id" text,
	"equipped_gloves_id" text,
	"claimed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_companions_account_id_unique" UNIQUE("account_id")
);
--> statement-breakpoint
CREATE TABLE "learning_daily_goal_history" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "learning_daily_goal_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"account_id" uuid NOT NULL,
	"question_count" integer,
	"changed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_daily_goal_history_count_range" CHECK ("learning_daily_goal_history"."question_count" is null or "learning_daily_goal_history"."question_count" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "learning_daily_goals" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"question_count" integer NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_daily_goals_count_range" CHECK ("learning_daily_goals"."question_count" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "learning_daily_question_claims" (
	"account_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"activity_date" date NOT NULL,
	"first_event_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_point_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"anonymous_subject_id" uuid,
	"appearance_id" text NOT NULL,
	"points_spent" integer NOT NULL,
	"idempotency_key" text,
	"redeemed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_point_redemptions_subject_shape" CHECK (("learning_point_redemptions"."account_id" is not null) <> ("learning_point_redemptions"."anonymous_subject_id" is not null)),
	CONSTRAINT "learning_point_redemptions_points_nonnegative" CHECK ("learning_point_redemptions"."points_spent" >= 0)
);
--> statement-breakpoint
CREATE TABLE "learning_reward_badges" (
	"account_id" uuid NOT NULL,
	"badge_id" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_reward_rules" (
	"event_code" text PRIMARY KEY NOT NULL,
	"amount" integer NOT NULL,
	"threshold_percent" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_reward_rules_amount_nonnegative" CHECK ("learning_reward_rules"."amount" >= 0),
	CONSTRAINT "learning_reward_rules_threshold_range" CHECK ("learning_reward_rules"."threshold_percent" is null or "learning_reward_rules"."threshold_percent" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "learning_reward_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid,
	"anonymous_subject_id" uuid,
	"unit" text NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_reward_transactions_subject_shape" CHECK (("learning_reward_transactions"."account_id" is not null) <> ("learning_reward_transactions"."anonymous_subject_id" is not null)),
	CONSTRAINT "learning_reward_transactions_nonzero" CHECK ("learning_reward_transactions"."amount" <> 0),
	CONSTRAINT "learning_reward_transactions_unit_sign" CHECK (("learning_reward_transactions"."unit" = 'xp' and "learning_reward_transactions"."amount" > 0) or ("learning_reward_transactions"."unit" = 'points'))
);
--> statement-breakpoint
CREATE TABLE "learning_xp_rule_overrides" (
	"event_code" text NOT NULL,
	"question_type" text NOT NULL,
	"amount" integer NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_xp_rule_overrides_event_code_question_type_pk" PRIMARY KEY("event_code","question_type"),
	CONSTRAINT "learning_xp_overrides_amount_nonnegative" CHECK ("learning_xp_rule_overrides"."amount" >= 0),
	CONSTRAINT "learning_xp_overrides_event_code" CHECK ("learning_xp_rule_overrides"."event_code" in ('questionHandledFirst', 'questionHandledRepeat', 'correctAnswerBonus')),
	CONSTRAINT "learning_xp_overrides_question_type" CHECK ("learning_xp_rule_overrides"."question_type" in ('single-choice.v1', 'true-false.v1'))
);
--> statement-breakpoint
CREATE TABLE "learning_badge_asset_versions" (
	"badge_id" text NOT NULL,
	"version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_badge_asset_versions_badge_id_version_pk" PRIMARY KEY("badge_id","version")
);
--> statement-breakpoint
CREATE TABLE "learning_badge_definitions" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"description" text,
	"material" text NOT NULL,
	"action" text NOT NULL,
	"threshold" integer NOT NULL,
	"asset_version" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"has_been_granted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_badge_definitions_threshold_range" CHECK ("learning_badge_definitions"."threshold" between 1 and 99999),
	CONSTRAINT "learning_badge_definitions_material" CHECK ("learning_badge_definitions"."material" in ('silver', 'gold')),
	CONSTRAINT "learning_badge_definitions_action" CHECK ("learning_badge_definitions"."action" in ('wordCompletion','reviewCompleted','practiceDay','dailyGoal','correctedMistake','accountCreated','wordbookCompletion')),
	CONSTRAINT "learning_badge_definitions_first_threshold" CHECK ("learning_badge_definitions"."action" in ('wordCompletion','reviewCompleted','practiceDay','wordbookCompletion') or "learning_badge_definitions"."threshold" = 1)
);
--> statement-breakpoint
CREATE TABLE "learning_badge_wordbook_completions" (
	"account_id" uuid NOT NULL,
	"wordbook_id" uuid NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_badge_wordbook_completions_account_id_wordbook_id_pk" PRIMARY KEY("account_id","wordbook_id")
);
--> statement-breakpoint
CREATE TABLE "learning_goal_achievements" (
	"account_id" uuid NOT NULL,
	"date" date NOT NULL,
	"achieved_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "learning_goal_achievements_account_id_date_pk" PRIMARY KEY("account_id","date"),
	CONSTRAINT "goal_achievement_reason" CHECK ("learning_goal_achievements"."reason" in ('practice','adjustment','reenabled'))
);
--> statement-breakpoint
CREATE TABLE "learning_goal_configuration" (
	"id" integer PRIMARY KEY NOT NULL,
	"mapping" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "goal_configuration_singleton" CHECK ("learning_goal_configuration"."id"=1),
	CONSTRAINT "goal_mapping_length" CHECK (jsonb_array_length("learning_goal_configuration"."mapping")=16)
);
--> statement-breakpoint
CREATE TABLE "learning_goal_plan_history" (
	"sequence" bigint GENERATED ALWAYS AS IDENTITY (sequence name "learning_goal_plan_history_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"targets" jsonb NOT NULL,
	"enabled" boolean NOT NULL,
	"changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_goal_plans" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"targets" jsonb NOT NULL,
	"enabled" boolean NOT NULL,
	"answers" jsonb NOT NULL,
	"completed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_goal_presets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"minutes" integer NOT NULL,
	"questions" integer NOT NULL,
	"words" integer NOT NULL,
	CONSTRAINT "goal_preset_ranges" CHECK ("learning_goal_presets"."minutes" between 1 and 1440 and "learning_goal_presets"."questions" between 1 and 100 and "learning_goal_presets"."words" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "learning_goal_word_days" (
	"account_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"date" date NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "learning_goal_word_days_account_id_date_word_id_pk" PRIMARY KEY("account_id","date","word_id")
);
--> statement-breakpoint
CREATE TABLE "learning_practice_clocks" (
	"account_id" uuid NOT NULL,
	"client_session_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"clock_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"last_received_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active" boolean NOT NULL,
	CONSTRAINT "learning_practice_clocks_account_id_client_session_id_session_id_pk" PRIMARY KEY("account_id","client_session_id","session_id"),
	CONSTRAINT "practice_clock_sequence_nonnegative" CHECK ("learning_practice_clocks"."sequence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "learning_practice_intervals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	CONSTRAINT "practice_interval_positive" CHECK ("learning_practice_intervals"."ended_at">"learning_practice_intervals"."started_at")
);
--> statement-breakpoint
ALTER TABLE "learning_buddy_form_levels" ADD CONSTRAINT "learning_buddy_form_levels_required_level_learning_account_levels_level_fk" FOREIGN KEY ("required_level") REFERENCES "public"."learning_account_levels"("level") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_buddy_form_unlocks" ADD CONSTRAINT "learning_buddy_form_unlocks_account_id_buddy_id_learning_buddy_ownership_account_id_buddy_id_fk" FOREIGN KEY ("account_id","buddy_id") REFERENCES "public"."learning_buddy_ownership"("account_id","buddy_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_buddy_ownership" ADD CONSTRAINT "learning_buddy_ownership_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_buddy_redemptions" ADD CONSTRAINT "learning_buddy_redemptions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_buddy_selections" ADD CONSTRAINT "learning_buddy_selections_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_companions" ADD CONSTRAINT "learning_companions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_goal_history" ADD CONSTRAINT "learning_daily_goal_history_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_goals" ADD CONSTRAINT "learning_daily_goals_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_daily_question_claims" ADD CONSTRAINT "learning_daily_question_claims_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_point_redemptions" ADD CONSTRAINT "learning_point_redemptions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_point_redemptions" ADD CONSTRAINT "learning_point_redemptions_appearance_id_learning_appearances_id_fk" FOREIGN KEY ("appearance_id") REFERENCES "public"."learning_appearances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_reward_badges" ADD CONSTRAINT "learning_reward_badges_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "learning_reward_transactions" ADD CONSTRAINT "learning_reward_transactions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "learning_buddy_redemptions_account_buddy_idx" ON "learning_buddy_redemptions" USING btree ("account_id","buddy_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_buddy_redemptions_account_key_idx" ON "learning_buddy_redemptions" USING btree ("account_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "learning_daily_goal_history_account_changed_idx" ON "learning_daily_goal_history" USING btree ("account_id","changed_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_daily_question_claims_scope_idx" ON "learning_daily_question_claims" USING btree ("account_id","question_id","activity_date");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_point_redemptions_account_appearance_idx" ON "learning_point_redemptions" USING btree ("account_id","appearance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_point_redemptions_account_key_idx" ON "learning_point_redemptions" USING btree ("account_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_reward_badges_account_badge_idx" ON "learning_reward_badges" USING btree ("account_id","badge_id");--> statement-breakpoint
CREATE UNIQUE INDEX "learning_reward_transactions_source_reason_idx" ON "learning_reward_transactions" USING btree ("source_type","source_id","reason");--> statement-breakpoint
CREATE INDEX "learning_reward_transactions_account_occurred_idx" ON "learning_reward_transactions" USING btree ("account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "goal_plan_history_account_date_idx" ON "learning_goal_plan_history" USING btree ("account_id","changed_at");
--> statement-breakpoint
CREATE INDEX "practice_intervals_account_start_idx" ON "learning_practice_intervals" USING btree ("account_id","started_at");
--> statement-breakpoint
ALTER TABLE "learning_badge_asset_versions" ADD CONSTRAINT "learning_badge_asset_versions_badge_id_learning_badge_definitions_id_fk" FOREIGN KEY ("badge_id") REFERENCES "public"."learning_badge_definitions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_badge_wordbook_completions" ADD CONSTRAINT "learning_badge_wordbook_completions_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_badge_wordbook_completions" ADD CONSTRAINT "learning_badge_wordbook_completions_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_goal_achievements" ADD CONSTRAINT "learning_goal_achievements_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_goal_plan_history" ADD CONSTRAINT "learning_goal_plan_history_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_goal_plans" ADD CONSTRAINT "learning_goal_plans_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_goal_word_days" ADD CONSTRAINT "learning_goal_word_days_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_practice_clocks" ADD CONSTRAINT "learning_practice_clocks_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_practice_clocks" ADD CONSTRAINT "learning_practice_clocks_client_session_id_learner_client_sessions_id_fk" FOREIGN KEY ("client_session_id") REFERENCES "public"."learner_client_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_practice_clocks" ADD CONSTRAINT "learning_practice_clocks_session_id_learning_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_training_sessions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_practice_intervals" ADD CONSTRAINT "learning_practice_intervals_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_practice_intervals" ADD CONSTRAINT "learning_practice_intervals_session_id_learning_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."learning_training_sessions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_learning_reward_history_mutation"()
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
  RAISE EXCEPTION 'learning reward history is append-only'
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "public"."prevent_learning_reward_history_mutation"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "learning_reward_transactions_prevent_update"
BEFORE UPDATE ON "public"."learning_reward_transactions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_reward_transactions_prevent_delete"
BEFORE DELETE ON "public"."learning_reward_transactions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_point_redemptions_prevent_update"
BEFORE UPDATE ON "public"."learning_point_redemptions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_point_redemptions_prevent_delete"
BEFORE DELETE ON "public"."learning_point_redemptions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_buddy_redemptions_prevent_update"
BEFORE UPDATE ON "public"."learning_buddy_redemptions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
--> statement-breakpoint
CREATE TRIGGER "learning_buddy_redemptions_prevent_delete"
BEFORE DELETE ON "public"."learning_buddy_redemptions"
FOR EACH ROW EXECUTE FUNCTION "public"."prevent_learning_reward_history_mutation"();
