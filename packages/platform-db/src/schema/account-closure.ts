import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./helpers";

/** No user FK: minimal financial evidence must survive account erasure. No email or raw payloads. */
export const accountClosures = pgTable("account_closure", {
  userId: uuid("user_id").primaryKey(),
  status: text("status").$type<"closing" | "closed">().notNull().default("closing"),
  billingArchive: jsonb("billing_archive").notNull().default({}),
  legalHold: boolean("legal_hold").notNull().default(false),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt,
  updatedAt,
}, table => [index("account_closure_billing_archive_idx").using("gin", table.billingArchive)]);
