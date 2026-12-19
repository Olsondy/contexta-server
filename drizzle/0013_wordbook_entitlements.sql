CREATE TABLE "redemption_code_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"scope_type" text NOT NULL,
	"wordbook_id" uuid,
	"duration_days" integer,
	"code_count" integer NOT NULL,
	"codes_expire_at" timestamp with time zone NOT NULL,
	"created_by_admin_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "redemption_code_batches_scope" CHECK (("redemption_code_batches"."scope_type" = 'wordbook' and "redemption_code_batches"."wordbook_id" is not null) or ("redemption_code_batches"."scope_type" = 'allPaid' and "redemption_code_batches"."wordbook_id" is null)),
	CONSTRAINT "redemption_code_batches_duration" CHECK ("redemption_code_batches"."duration_days" is null or "redemption_code_batches"."duration_days" between 1 and 3650),
	CONSTRAINT "redemption_code_batches_count" CHECK ("redemption_code_batches"."code_count" between 1 and 1000),
	CONSTRAINT "redemption_code_batches_name" CHECK (length(trim("redemption_code_batches"."name")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "redemption_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"redeemed_at" timestamp with time zone,
	"redeemed_by_account_id" uuid,
	"redemption_idempotency_key" text,
	CONSTRAINT "redemption_codes_shape" CHECK ("redemption_codes"."code" ~ '^[A-HJ-NP-Z2-9]{12}$'),
	CONSTRAINT "redemption_codes_redemption" CHECK (("redemption_codes"."redeemed_at" is null and "redemption_codes"."redeemed_by_account_id" is null and "redemption_codes"."redemption_idempotency_key" is null) or ("redemption_codes"."redeemed_at" is not null and "redemption_codes"."redeemed_by_account_id" is not null and "redemption_codes"."redemption_idempotency_key" is not null))
);
--> statement-breakpoint
CREATE TABLE "redemption_failures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"failed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wordbook_entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"wordbook_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"source" text NOT NULL,
	"redemption_code_id" uuid,
	"granted_by_admin_user_id" text,
	"grant_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_admin_user_id" text,
	"revoke_reason" text,
	CONSTRAINT "wordbook_entitlements_scope" CHECK (("wordbook_entitlements"."scope_type" = 'wordbook' and "wordbook_entitlements"."wordbook_id" is not null) or ("wordbook_entitlements"."scope_type" = 'allPaid' and "wordbook_entitlements"."wordbook_id" is null)),
	CONSTRAINT "wordbook_entitlements_period" CHECK ("wordbook_entitlements"."expires_at" is null or "wordbook_entitlements"."expires_at" > "wordbook_entitlements"."starts_at"),
	CONSTRAINT "wordbook_entitlements_source" CHECK (("wordbook_entitlements"."source" = 'grant' and "wordbook_entitlements"."granted_by_admin_user_id" is not null and length(trim("wordbook_entitlements"."grant_reason")) > 0 and "wordbook_entitlements"."redemption_code_id" is null) or ("wordbook_entitlements"."source" = 'redemption' and "wordbook_entitlements"."redemption_code_id" is not null) or "wordbook_entitlements"."source" = 'purchase'),
	CONSTRAINT "wordbook_entitlements_revocation" CHECK (("wordbook_entitlements"."revoked_at" is null and "wordbook_entitlements"."revoke_reason" is null and "wordbook_entitlements"."revoked_by_admin_user_id" is null) or ("wordbook_entitlements"."revoked_at" is not null and length(trim("wordbook_entitlements"."revoke_reason")) > 0))
);
--> statement-breakpoint
ALTER TABLE "wordbooks" ADD COLUMN "access_tier" text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE "redemption_code_batches" ADD CONSTRAINT "redemption_code_batches_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption_code_batches" ADD CONSTRAINT "redemption_code_batches_created_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("created_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD CONSTRAINT "redemption_codes_batch_id_redemption_code_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."redemption_code_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption_codes" ADD CONSTRAINT "redemption_codes_redeemed_by_account_id_learner_accounts_id_fk" FOREIGN KEY ("redeemed_by_account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redemption_failures" ADD CONSTRAINT "redemption_failures_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_entitlements" ADD CONSTRAINT "wordbook_entitlements_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_entitlements" ADD CONSTRAINT "wordbook_entitlements_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_entitlements" ADD CONSTRAINT "wordbook_entitlements_redemption_code_id_redemption_codes_id_fk" FOREIGN KEY ("redemption_code_id") REFERENCES "public"."redemption_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_entitlements" ADD CONSTRAINT "wordbook_entitlements_granted_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("granted_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordbook_entitlements" ADD CONSTRAINT "wordbook_entitlements_revoked_by_admin_user_id_admin_users_id_fk" FOREIGN KEY ("revoked_by_admin_user_id") REFERENCES "public"."admin_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "redemption_code_batches_created_idx" ON "redemption_code_batches" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "redemption_codes_code_idx" ON "redemption_codes" USING btree ("code");--> statement-breakpoint
CREATE INDEX "redemption_codes_batch_idx" ON "redemption_codes" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "redemption_codes_account_key_idx" ON "redemption_codes" USING btree ("redeemed_by_account_id","redemption_idempotency_key");--> statement-breakpoint
CREATE INDEX "redemption_failures_account_idx" ON "redemption_failures" USING btree ("account_id","failed_at");--> statement-breakpoint
CREATE INDEX "wordbook_entitlements_account_idx" ON "wordbook_entitlements" USING btree ("account_id","revoked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wordbook_entitlements_redemption_code_idx" ON "wordbook_entitlements" USING btree ("redemption_code_id");--> statement-breakpoint
ALTER TABLE "wordbooks" ADD CONSTRAINT "wordbooks_access_tier" CHECK ("wordbooks"."access_tier" in ('free', 'paid'));