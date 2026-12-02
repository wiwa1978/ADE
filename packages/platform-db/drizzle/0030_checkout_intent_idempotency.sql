ALTER TABLE "checkout_intents" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "checkout_intents" ADD COLUMN "checkout_url" text;--> statement-breakpoint
CREATE UNIQUE INDEX "checkout_intents_user_id_idempotency_key_idx" ON "checkout_intents" USING btree ("user_id","idempotency_key");
