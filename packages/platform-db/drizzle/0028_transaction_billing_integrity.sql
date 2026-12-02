DROP INDEX IF EXISTS "user_credits_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "transaction_orders_payment_id_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_orders_payment_id_idx" ON "transaction_orders" USING btree ("payment_id") WHERE "transaction_orders"."payment_id" is not null;--> statement-breakpoint
ALTER TABLE "subscription_events" ADD COLUMN "provider_event_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_events_provider_event_idx" ON "subscription_events" USING btree ("provider_subscription_id","event_type","provider_event_at");
