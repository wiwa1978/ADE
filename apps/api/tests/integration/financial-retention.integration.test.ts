import "../support/mock-billing-catalog";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { accountClosures, auditEntries, user } from "@platform/platform-db";
import { createFinancialRetentionService, financialRetentionPolicy } from "../../src/modules/billing/financial-retention";
import { createFixtureUser, openTestDatabase } from "../support/database";
const database = openTestDatabase();
afterAll(() => database.sql.end());
describe("approved financial retention", () => {
  it("requires a reason and records legal hold changes atomically", async () => {
    const userId = randomUUID();
    const service = createFinancialRetentionService({ db: database.db, policy: null });
    try {
      await database.db.insert(accountClosures).values({ userId, status: "closed", closedAt: new Date() });
      await expect(service.setLegalHold({ userId, held: true, reason: " " })).rejects.toThrow("reason");
      await service.setLegalHold({ userId, held: true, reason: "Pending financial inquiry" });
      expect((await database.db.select().from(accountClosures).where(eq(accountClosures.userId, userId)))[0]?.legalHold).toBe(true);
      await service.setLegalHold({ userId, held: false, reason: "Inquiry resolved" });
      expect((await database.db.select().from(accountClosures).where(eq(accountClosures.userId, userId)))[0]?.legalHold).toBe(false);
      const audit = await database.db.select().from(auditEntries).where(eq(auditEntries.targetId, userId));
      expect(audit.map(row => row.action).sort()).toEqual(["financial_archive.hold", "financial_archive.release_hold"]);
      await expect(service.setLegalHold({ userId: randomUUID(), held: true, reason: "Missing archive" })).rejects.toThrow("not found");
    } finally {
      await database.db.delete(accountClosures).where(eq(accountClosures.userId, userId));
      await database.db.delete(auditEntries).where(eq(auditEntries.targetId, userId));
    }
  });
  it("defaults off, rejects partial policy, and purges once while respecting holds, recent reversals and unfinished work", async () => {
    expect(await createFinancialRetentionService({ db: database.db, policy: null }).run({ apply: true })).toEqual({ enabled: false, candidates: 0, deleted: 0 });
    expect(() => financialRetentionPolicy(30)).toThrow();
    expect(() => financialRetentionPolicy(undefined, "approved")).toThrow();
    const live = await createFixtureUser(database.db, "retention");
    const ids: string[] = Array.from({ length: 7 }, () => randomUUID());
    ids.push(live.id);
    const old = new Date("2001-01-01");
    const now = new Date("2002-01-01");
    const reference = `test-policy-${randomUUID()}`;
    const service = createFinancialRetentionService({ db: database.db, policy: { days: 30, reference }, now: () => now });
    try {
      await database.db.insert(accountClosures).values(ids.map((userId, index) => ({
        userId, status: index === 2 ? "closing" as const : "closed" as const,
        closedAt: index === 3 ? now : old, updatedAt: index === 4 ? now : old,
        legalHold: index === 1,
        billingArchive: index === 5 ? { invoices: [{ refundStatus: "uncertain" }] } : index === 6 ? { orders: [{ status: "refund_pending" }] } : {},
      })));
      expect((await service.run()).candidates).toBe(1);
      expect(await database.db.select().from(accountClosures).where(inArray(accountClosures.userId, ids))).toHaveLength(8);
      const results = await Promise.all([service.run({ apply: true }), service.run({ apply: true })]);
      expect(results.reduce((sum, r) => sum + r.deleted, 0)).toBe(1);
      expect(await database.db.select().from(accountClosures).where(inArray(accountClosures.userId, ids))).toHaveLength(7);
      const audits = await database.db.select().from(auditEntries).where(eq(auditEntries.action, "financial_archive.retention"));
      const ours = audits.filter(row => (row.metadata as { policy?: string })?.policy === reference);
      expect(ours).toHaveLength(1);
      expect(ours[0]?.metadata).toMatchObject({ deleted: 1, retentionDays: 30 });
      expect(JSON.stringify(ours)).not.toContain(ids[0]);
    } finally {
      await database.db.delete(user).where(eq(user.id, live.id));
      await database.db.delete(accountClosures).where(inArray(accountClosures.userId, ids));
      await database.db.delete(auditEntries).where(and(eq(auditEntries.action, "financial_archive.retention"), eq(auditEntries.metadata, { policy: reference, retentionDays: 30, deleted: 1, cutoff: new Date(now.getTime() - 30 * 86_400_000).toISOString() })));
    }
  });
});
