import { and, eq, inArray, sql } from "drizzle-orm";
import { accountClosures, auditEntries, type PlatformDb } from "@platform/platform-db";

export type FinancialRetentionPolicy = { days: number; reference: string };
export function financialRetentionPolicy(days?: number, reference?: string): FinancialRetentionPolicy | null {
  if (days === undefined && !reference) return null;
  if (!Number.isSafeInteger(days) || days! < 1 || days! > 36_500 || !reference?.trim()) throw new Error("Financial retention requires a positive day count and an approved policy reference");
  return { days: days!, reference: reference.trim() };
}

/** Never infer a legal retention period. A configured, approved policy is required for deletion. */
export function createFinancialRetentionService(deps: {
  db: PlatformDb; policy: FinancialRetentionPolicy | null; now?: () => Date;
}) {
  async function run(input: { apply?: boolean; limit?: number } = {}) {
    if (!deps.policy) return { enabled: false, candidates: 0, deleted: 0 };
    const policy = financialRetentionPolicy(deps.policy.days, deps.policy.reference)!;
    const now = deps.now?.() ?? new Date();
    const cutoff = new Date(now.getTime() - policy.days * 86_400_000).toISOString();
    const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 100)));
    if (!Number.isFinite(limit)) throw new Error("Invalid retention batch size");
    return deps.db.transaction(async tx => {
      // Lock the same archive row used by late refunds/disputes. A new reversal moves updated_at
      // forward, so it gets a full retention period and cannot race a stale purge decision.
      const rows = await tx.execute(sql<{ user_id: string }>`
        select user_id from account_closure
        where status = 'closed' and legal_hold = false and closed_at < ${cutoff} and updated_at < ${cutoff}
          and not exists (select 1 from "user" where id = account_closure.user_id)
          and not jsonb_path_exists(billing_archive, '$.**.refundStatus ? (@ == "pending" || @ == "requested" || @ == "uncertain")')
          and not jsonb_path_exists(billing_archive, '$.**.status ? (@ == "pending" || @ == "pending_payment" || @ == "refund_pending")')
        order by closed_at, user_id for update skip locked limit ${limit}
      `);
      const ids = Array.from(rows).map(row => String(row.user_id));
      if (!input.apply || !ids.length) return { enabled: true, candidates: ids.length, deleted: 0, policy: policy.reference };
      const deleted = await tx.delete(accountClosures).where(and(inArray(accountClosures.userId, ids), eq(accountClosures.legalHold, false))).returning({ id: accountClosures.userId });
      // Audit count/policy in the SAME transaction; no deleted personal/financial data is copied.
      await tx.insert(auditEntries).values({
        action: "financial_archive.retention", outcome: "success", targetType: "account_closure",
        metadata: { policy: policy.reference, retentionDays: policy.days, deleted: deleted.length, cutoff },
      });
      return { enabled: true, candidates: ids.length, deleted: deleted.length, policy: policy.reference };
    });
  }
  async function setLegalHold(input: { userId: string; held: boolean; reason: string }) {
    const reason = input.reason.trim();
    if (!reason || reason.length > 500) throw new Error("A reason of 1–500 characters is required");
    return deps.db.transaction(async tx => {
      const changed = await tx.update(accountClosures).set({ legalHold: input.held }).where(eq(accountClosures.userId, input.userId)).returning({ userId: accountClosures.userId });
      if (!changed.length) throw new Error("Financial archive not found");
      await tx.insert(auditEntries).values({ action: input.held ? "financial_archive.hold" : "financial_archive.release_hold", outcome: "success", targetType: "account_closure", targetId: input.userId, metadata: { reason } });
      return { held: input.held };
    });
  }
  return { run, setLegalHold };
}
