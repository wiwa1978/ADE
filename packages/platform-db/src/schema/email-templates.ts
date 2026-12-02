import { integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { updatedAt } from "./helpers";

export const emailTemplateSettings = pgTable("email_template_settings", {
  key: text("key").primaryKey(),
  content: jsonb("content").notNull(),
  revision: integer("revision").notNull(),
  updatedByUserId: uuid("updated_by_user_id").references(() => user.id, { onDelete: "set null" }),
  updatedAt,
});
