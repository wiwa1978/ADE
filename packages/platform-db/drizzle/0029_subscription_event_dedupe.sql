-- Subscription event audit dedupe.
--
-- `subscription_events_provider_event_idx` covers three nullable columns, and Postgres treats
-- NULLs as distinct in a unique index by default. A replayed event that carried no signed
-- timestamp therefore inserted a second audit row every time it was redelivered, which is the
-- opposite of what the index exists for. Recreating it as a NULLS NOT DISTINCT unique constraint
-- makes the `on conflict do nothing` in `recordSubscriptionEventWith` collapse those replays.
--
-- Duplicates already written are collapsed first, keeping the earliest row of each group, or the
-- constraint cannot be created.
DELETE FROM "subscription_events" a
USING "subscription_events" b
WHERE a."provider_subscription_id" IS NOT DISTINCT FROM b."provider_subscription_id"
  AND a."event_type" = b."event_type"
  AND a."provider_event_at" IS NOT DISTINCT FROM b."provider_event_at"
  AND (a."created_at", a."id") > (b."created_at", b."id");--> statement-breakpoint
DROP INDEX IF EXISTS "subscription_events_provider_event_idx";--> statement-breakpoint
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_provider_event_idx" UNIQUE NULLS NOT DISTINCT ("provider_subscription_id", "event_type", "provider_event_at");
