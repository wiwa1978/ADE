CREATE TABLE "account_closure" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'closing' NOT NULL,
	"billing_archive" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
