ALTER TABLE "user" ADD COLUMN "date_format" text DEFAULT 'dd/MM/yyyy' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "time_format" text DEFAULT '24h' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_date_format_check" CHECK ("user"."date_format" in ('dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_time_format_check" CHECK ("user"."time_format" in ('24h', '12h'));