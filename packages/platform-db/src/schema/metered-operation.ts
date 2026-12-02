import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { id, createdAt } from "./helpers";

/** An operation and its debit commit together. Retries return the committed result. */
export const meteredOperations = pgTable("metered_operation", {
  id,
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  fingerprint: text("fingerprint").notNull(),
  result: jsonb("result").notNull(),
  createdAt,
}, (table) => [
  uniqueIndex("metered_operation_user_key_unique").on(table.userId, table.key),
  index("metered_operation_saved_result_idx").on(table.userId, table.fingerprint, table.createdAt),
]);
