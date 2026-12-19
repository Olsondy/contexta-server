CREATE TABLE "card_reading_likes" (
	"account_id" uuid NOT NULL,
	"word_id" uuid NOT NULL,
	"card_reading_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_reading_likes_account_id_word_id_card_reading_hash_pk" PRIMARY KEY("account_id","word_id","card_reading_hash"),
	CONSTRAINT "card_reading_likes_hash_shape" CHECK ("card_reading_likes"."card_reading_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "card_reading_likes" ADD CONSTRAINT "card_reading_likes_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_reading_likes" ADD CONSTRAINT "card_reading_likes_word_id_words_id_fk" FOREIGN KEY ("word_id") REFERENCES "public"."words"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_reading_likes_target_idx" ON "card_reading_likes" USING btree ("word_id","card_reading_hash");