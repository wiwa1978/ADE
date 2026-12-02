/** Operator-only CLI. Uses the database runtime role; never exposes archive contents. */
import { createPlatformDb } from "@platform/platform-db";
import { createFinancialRetentionService, financialRetentionPolicy } from "../src/modules/billing/financial-retention";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const { db, sql } = createPlatformDb({ connectionString, max: 1 });
try {
  const days = process.env.FINANCIAL_ARCHIVE_RETENTION_DAYS?.trim();
  const service = createFinancialRetentionService({ db, policy: financialRetentionPolicy(days ? Number(days) : undefined, process.env.FINANCIAL_ARCHIVE_RETENTION_POLICY) });
  const [command = "preview", id, ...reason] = process.argv.slice(2);
  if (command === "preview" || command === "apply") console.log(await service.run({ apply: command === "apply" }));
  else if (["hold", "release-hold"].includes(command) && id && /^[0-9a-f-]{36}$/i.test(id)) console.log(await service.setLegalHold({ userId: id, held: command === "hold", reason: reason.join(" ") }));
  else throw new Error("Usage: financial-retention.ts [preview|apply|hold UUID REASON|release-hold UUID REASON]");
} finally { await sql.end(); }
