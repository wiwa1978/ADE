import { and, eq, or, sql } from "drizzle-orm";
import { accountClosures, subscriptionPayments, user, type PlatformDb } from "@platform/platform-db";
import { z } from "zod";

export type InvoiceReversal = {
  paymentId: string;
  kind: "refund" | "dispute";
  referenceId?: string | null;
  reversalStatus?: string | null;
  amount?: number;
  currency?: string;
  partial?: boolean;
};
const reversalSchema = z.object({ kind: z.enum(["refund", "dispute"]), referenceId: z.string().nullable(), amount: z.number().int().nonnegative(), currency: z.string() });
const receiptSchema = z.object({
  paymentId: z.string(), paymentProvider: z.string(), priceInclVat: z.number().int().nonnegative(), currency: z.string(), status: z.string(),
  refundStatus: z.string().nullable().optional(), financialReversals: z.array(reversalSchema).optional(),
}).passthrough();
type Receipt = z.infer<typeof receiptSchema>;

export async function loadArchivedSubscriptionReceipts(db: PlatformDb, provider: string, paymentIds: string[]) {
  const receipts = new Map<string, Receipt>();
  for (let offset = 0; offset < paymentIds.length; offset += 100) {
    const ids = new Set(paymentIds.slice(offset, offset + 100));
    const archives = await db.select({ billingArchive: accountClosures.billingArchive }).from(accountClosures).where(or(...[...ids].map(paymentId =>
      sql`${accountClosures.billingArchive} @> ${JSON.stringify({ payments: [{ paymentProvider: provider, paymentId }] })}::jsonb`,
    ))).limit(101);
    if (archives.length > 100) throw new Error("Archived invoice identities are ambiguous");
    for (const archive of archives) {
      const data = z.object({ payments: z.array(receiptSchema) }).parse(archive.billingArchive);
      for (const receipt of data.payments) if (receipt.paymentProvider === provider && ids.has(receipt.paymentId)) {
        if (receipts.has(receipt.paymentId)) throw new Error("Archived invoice identity is duplicated");
        receipts.set(receipt.paymentId, receipt);
      }
    }
  }
  return receipts;
}

export async function recordArchivedRefundFailure(db: PlatformDb, provider: string, input: { paymentId: string; refundId: string; status: string }) {
  await db.transaction(async tx => {
    const lookup = JSON.stringify({ payments: [{ paymentProvider: provider, paymentId: input.paymentId }] });
    const archives = await tx.select().from(accountClosures).where(sql`${accountClosures.billingArchive} @> ${lookup}::jsonb`).limit(2).for("update");
    if (archives.length !== 1) throw new Error("Refund has no uniquely identified archived invoice");
    const archive = archives[0]!;
    const data = z.object({ payments: z.array(receiptSchema) }).passthrough().parse(archive.billingArchive);
    const observations = z.record(z.string(), z.string()).parse((data.refundObservations as Record<string, unknown> | undefined) ?? {});
    await tx.update(accountClosures).set({ billingArchive: { ...data, refundObservations: { ...observations, [`${provider}:${input.paymentId}:${input.refundId}`]: input.status } }, updatedAt: new Date() }).where(eq(accountClosures.userId, archive.userId));
  });
}

function reverse(receipt: Receipt, input: InvoiceReversal) {
  if (input.partial && (input.amount === undefined || !input.currency || !input.referenceId)) throw new Error("Partial refund needs an amount, currency and refund ID");
  const amount = input.amount ?? receipt.priceInclVat;
  const currency = input.currency ?? receipt.currency;
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > receipt.priceInclVat || currency !== receipt.currency) throw new Error("Reversal amount or currency does not match the invoice");
  const financialReversals = receipt.financialReversals ?? [];
  const previous = financialReversals.find(item => item.kind === input.kind && item.referenceId === (input.referenceId ?? null));
  if (previous) {
    if (previous.amount !== amount || previous.currency !== currency) throw new Error("Provider reversal ID was reused with different financial data");
    return { receipt, outcome: "already_reversed" as const };
  }
  const entry = { kind: input.kind, referenceId: input.referenceId ?? null, amount, currency };
  const refundedAmount = financialReversals.filter(item => item.kind === "refund").reduce((sum, item) => sum + item.amount, 0);
  // A reference-free provider payment status confirms the whole invoice. It is
  // not another refund and must not be added to the per-refund ledger.
  const aggregateConfirmation = input.kind === "refund" && !input.referenceId;
  if (input.kind === "refund" && !aggregateConfirmation && refundedAmount + amount > receipt.priceInclVat) throw new Error("Cumulative refunds exceed the invoice total");
  const full = receipt.status === "refunded" || input.kind === "dispute" || aggregateConfirmation || refundedAmount + amount === receipt.priceInclVat;
  const updated = {
    ...receipt,
    status: full ? "refunded" : "completed",
    refundStatus: full ? (receipt.refundStatus === "dispute_lost" ? "dispute_lost" : input.kind === "dispute" ? input.reversalStatus ?? "dispute_lost" : "refunded") : "partially_refunded",
    financialReversals: aggregateConfirmation ? financialReversals : [...financialReversals, entry],
  };
  return { receipt: updated, outcome: receipt.status === "refunded" ? "already_reversed" as const : "reversed" as const };
}

/** Provider identity resolves receipts; webhook metadata never selects the account. */
export function createInvoiceReversalStore(db: PlatformDb, paymentProvider: string) {
  return async (input: InvoiceReversal) => db.transaction(async tx => {
    const identity = and(eq(subscriptionPayments.paymentProvider, paymentProvider), eq(subscriptionPayments.paymentId, input.paymentId));
    const owner = await tx.query.subscriptionPayments.findFirst({ where: identity, columns: { userId: true } });
    // Serialize with account erasure and refund creation, including the interval
    // between locating an invoice and acquiring its lock.
    if (owner) await tx.select({ id: user.id }).from(user).where(eq(user.id, owner.userId)).for("update");
    const [invoice] = await tx.select().from(subscriptionPayments).where(identity).for("update");
    if (invoice) {
      const snapshot = invoice.paymentSnapshot && typeof invoice.paymentSnapshot === "object" ? invoice.paymentSnapshot : {};
      const result = reverse(receiptSchema.parse({ ...invoice, status: invoice.paymentStatus, financialReversals: (snapshot as Record<string, unknown>).financialReversals }), input);
      const attempt = snapshot as { refundAttemptId?: string; adminRefund?: { refundId?: string } };
      const unrelatedPendingAttempt = result.receipt.status !== "refunded" && attempt.refundAttemptId
        && ["requested", "pending", "uncertain"].includes(invoice.refundStatus ?? "")
        && attempt.adminRefund?.refundId !== input.referenceId;
      await tx.update(subscriptionPayments).set({
        paymentStatus: result.receipt.status as typeof invoice.paymentStatus,
        refundStatus: unrelatedPendingAttempt ? invoice.refundStatus : result.receipt.refundStatus,
        paymentSnapshot: { ...snapshot, financialReversals: result.receipt.financialReversals, reversal: { kind: input.kind, referenceId: input.referenceId ?? null } },
        updatedAt: new Date(),
      }).where(eq(subscriptionPayments.id, invoice.id));
      return result.outcome;
    }
    const lookup = JSON.stringify({ payments: [{ paymentProvider, paymentId: input.paymentId }] });
    const archives = await tx.select().from(accountClosures).where(sql`${accountClosures.billingArchive} @> ${lookup}::jsonb`).limit(2).for("update");
    if (archives.length !== 1) throw new Error("Reversal has no uniquely identified subscription invoice or archived receipt");
    const archive = archives[0]!;
    const data = z.object({ payments: z.array(receiptSchema) }).passthrough().parse(archive.billingArchive);
    const matches = data.payments.filter(payment => payment.paymentProvider === paymentProvider && payment.paymentId === input.paymentId);
    if (matches.length !== 1) throw new Error("Archived payment identity is ambiguous");
    const result = reverse(matches[0]!, input);
    await tx.update(accountClosures).set({ billingArchive: { ...data, payments: data.payments.map(payment => payment === matches[0] ? result.receipt : payment) }, updatedAt: new Date() }).where(eq(accountClosures.userId, archive.userId));
    return result.outcome;
  });
}
