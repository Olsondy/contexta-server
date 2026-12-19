CREATE TABLE "purchase_order_events" (
	"sequence" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "purchase_order_events_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"order_id" uuid NOT NULL,
	"status" text NOT NULL,
	"cause" text NOT NULL,
	"transaction_id" text,
	"entitlement_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_events_status" CHECK ("purchase_order_events"."status" in ('created','paid','granted','failed','closed'))
);
--> statement-breakpoint
CREATE TABLE "purchase_order_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"key_digest" text NOT NULL,
	"request_digest" text NOT NULL,
	"order_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"out_trade_no" text NOT NULL,
	"account_id" uuid NOT NULL,
	"product_id" text NOT NULL,
	"kind" text NOT NULL,
	"wordbook_id" uuid,
	"duration_days" integer,
	"price_fen" integer NOT NULL,
	"environment" text NOT NULL,
	"application_environment" text NOT NULL,
	"app_id" text NOT NULL,
	"offer_id" text NOT NULL,
	"subject_digest" text,
	"protected_openid" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_number" CHECK ("purchase_orders"."out_trade_no" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,31}$'),
	CONSTRAINT "purchase_orders_product" CHECK ("purchase_orders"."product_id" ~ '^[A-Za-z0-9_-]{1,20}$'),
	CONSTRAINT "purchase_orders_price" CHECK ("purchase_orders"."price_fen" > 0),
	CONSTRAINT "purchase_orders_identity_pair" CHECK (("purchase_orders"."subject_digest" is null) = ("purchase_orders"."protected_openid" is null)),
	CONSTRAINT "purchase_orders_environment" CHECK ("purchase_orders"."environment" in ('sandbox','production')),
	CONSTRAINT "purchase_orders_terms" CHECK (("purchase_orders"."kind" = 'wordbook' and "purchase_orders"."wordbook_id" is not null and "purchase_orders"."duration_days" is null) or ("purchase_orders"."kind" = 'quarterly' and "purchase_orders"."wordbook_id" is null and "purchase_orders"."duration_days" = 90) or ("purchase_orders"."kind" = 'yearly' and "purchase_orders"."wordbook_id" is null and "purchase_orders"."duration_days" = 365))
);
--> statement-breakpoint
CREATE TABLE "purchase_reconciliations" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 12 NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"last_queried_at" timestamp with time zone,
	"locked_at" timestamp with time zone,
	"locked_by" text,
	"last_failure_code" text,
	"completed_at" timestamp with time zone,
	CONSTRAINT "purchase_reconciliations_attempts" CHECK ("purchase_reconciliations"."attempts" >= 0),
	CONSTRAINT "purchase_reconciliations_max_attempts" CHECK ("purchase_reconciliations"."max_attempts" between 1 and 100 and "purchase_reconciliations"."attempts" <= "purchase_reconciliations"."max_attempts")
);
--> statement-breakpoint
CREATE TABLE "purchase_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"refund_id" text NOT NULL,
	"refund_fen" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_refunds_amount" CHECK ("purchase_refunds"."refund_fen" > 0)
);
--> statement-breakpoint
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_events" ADD CONSTRAINT "purchase_order_events_entitlement_id_wordbook_entitlements_id_fk" FOREIGN KEY ("entitlement_id") REFERENCES "public"."wordbook_entitlements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_keys" ADD CONSTRAINT "purchase_order_keys_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_keys" ADD CONSTRAINT "purchase_order_keys_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_account_id_learner_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."learner_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_wordbook_id_wordbooks_id_fk" FOREIGN KEY ("wordbook_id") REFERENCES "public"."wordbooks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_reconciliations" ADD CONSTRAINT "purchase_reconciliations_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_refunds" ADD CONSTRAINT "purchase_refunds_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_order_events_order_idx" ON "purchase_order_events" USING btree ("order_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_order_events_entitlement_idx" ON "purchase_order_events" USING btree ("entitlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_order_events_delivery_idx" ON "purchase_order_events" USING btree ("order_id") WHERE "purchase_order_events"."cause" = 'delivery';--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_order_keys_account_key_idx" ON "purchase_order_keys" USING btree ("account_id","key_digest");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_orders_out_trade_no_idx" ON "purchase_orders" USING btree ("out_trade_no");--> statement-breakpoint
CREATE INDEX "purchase_orders_account_product_idx" ON "purchase_orders" USING btree ("account_id","product_id");--> statement-breakpoint
CREATE INDEX "purchase_reconciliations_due_idx" ON "purchase_reconciliations" USING btree ("available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_refunds_provider_id_idx" ON "purchase_refunds" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "purchase_refunds_order_idx" ON "purchase_refunds" USING btree ("order_id");
--> statement-breakpoint
-- Only irreversible account finalization may erase the identity pair.
-- Commercial snapshots, statuses, payment keys and refund facts cannot be rewritten.
CREATE FUNCTION reject_purchase_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'purchase_orders' AND TG_OP = 'UPDATE' THEN
    IF NEW.subject_digest IS NULL AND NEW.protected_openid IS NULL
      AND (to_jsonb(NEW) - ARRAY['subject_digest', 'protected_openid'])
        = (to_jsonb(OLD) - ARRAY['subject_digest', 'protected_openid'])
      AND EXISTS (
        SELECT 1 FROM public.learner_closure_requests
        WHERE account_id = OLD.account_id AND status = 'finalizing'
      )
    THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'purchase history is append-only' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER purchase_orders_immutable BEFORE UPDATE OR DELETE ON purchase_orders
FOR EACH ROW EXECUTE FUNCTION reject_purchase_history_mutation();
--> statement-breakpoint
CREATE TRIGGER purchase_order_events_immutable BEFORE UPDATE OR DELETE ON purchase_order_events
FOR EACH ROW EXECUTE FUNCTION reject_purchase_history_mutation();
--> statement-breakpoint
CREATE TRIGGER purchase_order_keys_immutable BEFORE UPDATE OR DELETE ON purchase_order_keys
FOR EACH ROW EXECUTE FUNCTION reject_purchase_history_mutation();
--> statement-breakpoint
CREATE TRIGGER purchase_refunds_immutable BEFORE UPDATE OR DELETE ON purchase_refunds
FOR EACH ROW EXECUTE FUNCTION reject_purchase_history_mutation();
