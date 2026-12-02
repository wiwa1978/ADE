CREATE TABLE "billing_reconciliation_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"type" text NOT NULL,
	"resource_id" text NOT NULL,
	"local_resource_type" text,
	"message" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"unrepairable" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"acknowledgement_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_reconciliation_issues_status_check" CHECK ("billing_reconciliation_issues"."status" in ('open', 'acknowledged', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "billing_reconciliation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"issue_count" integer NOT NULL,
	"unresolved_count" integer NOT NULL,
	"repairs_attempted" integer NOT NULL,
	"repairs_succeeded" integer NOT NULL,
	"repairs_failed" integer NOT NULL,
	"repairs_unrepairable" integer NOT NULL,
	"counts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "billing_reconciliation_issues" ADD CONSTRAINT "billing_reconciliation_issues_acknowledged_by_user_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_reconciliation_issues_identity_idx" ON "billing_reconciliation_issues" USING btree ("provider","type","resource_id");--> statement-breakpoint
CREATE INDEX "billing_reconciliation_issues_status_last_seen_idx" ON "billing_reconciliation_issues" USING btree ("status","last_seen_at");--> statement-breakpoint
CREATE INDEX "billing_reconciliation_runs_checked_at_idx" ON "billing_reconciliation_runs" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "billing_reconciliation_runs_provider_checked_at_idx" ON "billing_reconciliation_runs" USING btree ("provider","checked_at");
