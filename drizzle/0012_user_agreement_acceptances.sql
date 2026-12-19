CREATE TABLE "user_agreement_acceptances" (
	"account_id" uuid NOT NULL,
	"version" text NOT NULL,
	"source" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_agreement_acceptances_account_id_version_pk" PRIMARY KEY("account_id","version"),
	CONSTRAINT "user_agreement_acceptances_version_shape" CHECK ("user_agreement_acceptances"."version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'),
	CONSTRAINT "user_agreement_acceptances_source" CHECK ("user_agreement_acceptances"."source" in ('login', 'prompt'))
);
--> statement-breakpoint
ALTER TABLE "user_agreement_acceptances" ADD CONSTRAINT "user_agreement_acceptances_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_agreement_acceptances_latest_idx" ON "user_agreement_acceptances" USING btree ("account_id","accepted_at");