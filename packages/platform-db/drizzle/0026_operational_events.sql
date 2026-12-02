CREATE TABLE "operational_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"category" text NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"user_id" uuid,
	"source" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"request_id" text,
	"ip" text,
	"user_agent" text,
	"duration_ms" integer,
	"error_code" text,
	"error_message" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operational_events_category_check" CHECK ("operational_events"."category" in ('authentication', 'integration', 'synchronization')),
	CONSTRAINT "operational_events_outcome_check" CHECK ("operational_events"."outcome" in ('started', 'success', 'failure')),
	CONSTRAINT "operational_events_duration_nonnegative" CHECK ("operational_events"."duration_ms" is null or "operational_events"."duration_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "operational_events" ADD CONSTRAINT "operational_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operational_events_created_at_idx" ON "operational_events" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX "operational_events_category_outcome_created_idx" ON "operational_events" USING btree ("category","outcome","created_at");
--> statement-breakpoint
CREATE INDEX "operational_events_user_created_idx" ON "operational_events" USING btree ("user_id","created_at");
