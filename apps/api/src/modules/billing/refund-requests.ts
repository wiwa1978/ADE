import { sql } from "drizzle-orm";
import { creditPurchases, transactionOrders, type PlatformDb } from "@platform/platform-db";

export type ReceiptRefundState = {
  paymentId: string; refundId?: string; attemptId?: string;
  status: "requested" | "pending" | "uncertain" | "failed" | "succeeded";
};
type Attempt = { attemptId: string; status: ReceiptRefundState["status"]; refundId?: string };
type Receipt = { id: string; userId: string; paymentId: string; status: string; snapshot: { adminRefund?: Attempt } | null };

/** Durable admission and response ordering shared by optional billing models. */
export function createReceiptRefundRequests(db: PlatformDb, mode: "credits" | "transactions", provider: string) {
  const table = mode === "credits" ? creditPurchases : transactionOrders;
  const snapshot = mode === "credits" ? creditPurchases.paymentSnapshot : transactionOrders.refundSnapshot;
  const snapshotColumn = sql.identifier(snapshot.name);
  const status = mode === "credits" ? creditPurchases.paymentStatus : transactionOrders.status;
  const settled = mode === "credits" ? "completed" : "paid";

  async function claim(receiptId: string) {
    return db.transaction(async tx => {
      const [owner] = await tx.execute<{ userId: string }>(sql`select user_id as "userId" from ${table} where id=${receiptId} and payment_provider=${provider}`);
      if (!owner) throw new Error("Payment receipt not found");
      await tx.execute(sql`select id from "user" where id=${owner.userId} for update`);
      const closing = await tx.execute(sql`select user_id from account_closure where user_id=${owner.userId}`);
      if (closing.length) throw new Error("Account closure is in progress; new refund requests are disabled");
      const [receipt] = await tx.execute<Receipt>(sql`select id, user_id as "userId", payment_id as "paymentId", ${status} as status, ${snapshot} as snapshot from ${table} where id=${receiptId} and payment_provider=${provider} for update`);
      if (!receipt?.paymentId || receipt.status !== settled) throw new Error("Payment is not refundable or already has a refund in progress");
      const previous = receipt.snapshot?.adminRefund;
      if (previous && previous.status !== "failed") throw new Error("A refund is already in progress or completed");
      if (mode === "transactions") {
        const entitlements = await tx.execute<{ status: string }>(sql`select status from transaction_entitlements where order_id=${receipt.id} for update`);
        if (entitlements.some(item => item.status === "consumed")) throw new Error("Orders with consumed entitlements cannot be refunded");
        await tx.execute(sql`update transaction_orders set status='refund_pending' where id=${receipt.id}`);
      }
      const attempt: Attempt = { attemptId: crypto.randomUUID(), status: "requested" };
      await tx.execute(sql`update ${table} set ${snapshotColumn}=jsonb_set(coalesce(${snapshot}, '{}'::jsonb), '{adminRefund}', ${JSON.stringify(attempt)}::jsonb), updated_at=now() where id=${receipt.id}`);
      return { ...receipt, attemptId: attempt.attemptId };
    });
  }

  async function record(input: ReceiptRefundState) {
    return db.transaction(async tx => {
      const [receipt] = await tx.execute<Receipt>(sql`select id, user_id as "userId", payment_id as "paymentId", ${status} as status, ${snapshot} as snapshot from ${table} where payment_id=${input.paymentId} and payment_provider=${provider} for update`);
      if (!receipt) throw new Error("Refund payment receipt not found");
      const attempt = receipt.snapshot?.adminRefund ?? (input.status === "succeeded" && input.refundId ? { attemptId: `provider:${input.refundId}`, refundId: input.refundId, status: "pending" as const } : undefined);
      // Provider-initiated failures change no money and need no local request.
      if (!attempt) return;
      if (attempt.status === "succeeded" || ((receipt.status === "refunded" || receipt.status === "partially_refunded") && input.status !== "succeeded")) return;
      const matches = input.attemptId ? input.attemptId === attempt.attemptId : input.refundId && input.refundId === attempt.refundId;
      if (!matches) throw new Error("Refund attempt is ambiguous; operator reconciliation required");
      if (attempt.status === "failed" && input.status !== "succeeded") return;
      const next = { ...attempt, status: input.status, ...(input.refundId ? { refundId: input.refundId } : {}) };
      await tx.execute(sql`update ${table} set ${snapshotColumn}=jsonb_set(coalesce(${snapshot}, '{}'::jsonb), '{adminRefund}', ${JSON.stringify(next)}::jsonb), updated_at=now() where id=${receipt.id}`);
      if (mode === "transactions" && input.status === "failed") {
        await tx.execute(sql`update transaction_orders set status='paid', updated_at=now() where id=${receipt.id} and status='refund_pending'`);
      }
    });
  }
  return { claim, record };
}
