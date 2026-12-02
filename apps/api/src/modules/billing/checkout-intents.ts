import { and, eq, inArray, lt, sql } from "drizzle-orm";

import { accountClosures, checkoutIntents, userSubscriptions } from "@platform/platform-db";
import type { PlatformDb, PlatformDbExecutor } from "@platform/platform-db";

export class CheckoutConflictError extends Error {}

export type CheckoutBillingMode = "credits" | "subscriptions" | "transactions";
export type CheckoutIntentStatus = "pending" | "completed" | "failed" | "cancelled" | "expired";

export type CheckoutIntentRecord = {
  id: string;
  userId: string;
  billingMode: CheckoutBillingMode;
  packageKey: string | null;
  planKey: string | null;
  productId: string;
  discountCode: string | null;
  referenceId: string;
  paymentId: string | null;
  idempotencyKey: string | null;
  checkoutUrl: string | null;
  status: CheckoutIntentStatus;
  metadata: unknown;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  failedAt: Date | null;
};

export type CreateCheckoutIntentInput = {
  userId: string;
  billingMode: CheckoutBillingMode;
  packageKey?: string;
  planKey?: string;
  productId: string;
  discountCode?: string;
  metadata?: Record<string, unknown>;
};

export type CheckoutIntentsService = {
  create: (input: CreateCheckoutIntentInput, executor?: PlatformDbExecutor) => Promise<CheckoutIntentRecord>;
  /**
   * Insert-or-return keyed on `(userId, idempotencyKey)`. The unique index is the arbiter, so two
   * concurrent requests carrying one key produce exactly one intent and one provider session.
   */
  claim: (
    input: CreateCheckoutIntentInput & { idempotencyKey: string },
    executor?: PlatformDbExecutor,
  ) => Promise<{ intent: CheckoutIntentRecord; replayed: boolean }>;
  attachCheckoutUrl: (input: { id: string; checkoutUrl: string }, executor?: PlatformDbExecutor) => Promise<unknown>;
  markCreationUncertain: (input: { id: string }, executor?: PlatformDbExecutor) => Promise<unknown>;
  findByIdempotencyKey: (userId: string, idempotencyKey: string) => Promise<CheckoutIntentRecord | null>;
  findByReferenceId: (referenceId: string) => Promise<CheckoutIntentRecord | null>;
  markPending: (input: { id: string; paymentId: string }, executor?: PlatformDbExecutor) => Promise<unknown>;
  markCompleted: (input: { id: string; paymentId: string }, executor?: PlatformDbExecutor) => Promise<unknown>;
  markFailed: (input: { id: string; paymentId?: string | null }, executor?: PlatformDbExecutor) => Promise<unknown>;
  markExpired: (input: { id: string }, executor?: PlatformDbExecutor) => Promise<unknown>;
  failPendingByReferenceIds: (referenceIds: readonly string[], executor?: PlatformDbExecutor) => Promise<{ failed: number }>;
  expireStalePending: (input: { olderThan: Date }, executor?: PlatformDbExecutor) => Promise<{ expired: number }>;
};

type CheckoutIntentsServiceDeps = {
  db: PlatformDb;
};

export function createCheckoutIntentReference() {
  return crypto.randomUUID();
}

export function createCheckoutIntentsService(deps: CheckoutIntentsServiceDeps): CheckoutIntentsService {
  function intentValues(input: CreateCheckoutIntentInput & { idempotencyKey?: string }) {
    return {
      userId: input.userId,
      billingMode: input.billingMode,
      packageKey: input.packageKey ?? null,
      planKey: input.planKey ?? null,
      productId: input.productId,
      discountCode: input.discountCode ?? null,
      referenceId: createCheckoutIntentReference(),
      idempotencyKey: input.idempotencyKey ?? null,
      status: "pending" as const,
      metadata: input.metadata ?? null,
    };
  }

  async function create(input: CreateCheckoutIntentInput, executor: PlatformDbExecutor = deps.db) {
    return (await claim({ ...input, idempotencyKey: crypto.randomUUID() }, executor)).intent;
  }

  async function claim(
    input: CreateCheckoutIntentInput & { idempotencyKey: string },
    executor: PlatformDbExecutor = deps.db,
  ): Promise<{ intent: CheckoutIntentRecord; replayed: boolean }> {
    if (executor === deps.db) return deps.db.transaction((tx) => claim(input, tx));
    await executor.execute(sql`select id from "user" where id = ${input.userId} for update`);
    if (await executor.query.accountClosures.findFirst({ where: eq(accountClosures.userId, input.userId) })) {
      throw new CheckoutConflictError("Account closure is in progress; new purchases are disabled");
    }
    if (input.billingMode === "subscriptions") {
      // Serializes checkout admission with other admission/offboarding work for
      // this account. The provider call is deliberately outside this transaction.
      const prior = await executor.query.checkoutIntents.findFirst({ where: and(
        eq(checkoutIntents.userId, input.userId), eq(checkoutIntents.idempotencyKey, input.idempotencyKey),
      ) });
      if (prior) return { intent: prior, replayed: true };
      const recurring = await executor.query.userSubscriptions.findMany({ where: eq(userSubscriptions.userId, input.userId) });
      if (recurring.some((row) => !["canceled", "expired"].includes(row.status))) {
        throw new CheckoutConflictError("Manage your existing subscription through the billing portal");
      }
      const pending = await executor.query.checkoutIntents.findFirst({ where: and(
        eq(checkoutIntents.userId, input.userId), eq(checkoutIntents.billingMode, "subscriptions"),
        inArray(checkoutIntents.status, recurring.length === 0 ? ["pending", "failed", "completed"] : ["pending", "failed"]),
      ) });
      if (pending) throw new CheckoutConflictError("An existing subscription checkout must be completed or resolved first");
    }
    const [inserted] = await executor
      .insert(checkoutIntents)
      .values(intentValues(input))
      .onConflictDoNothing({ target: [checkoutIntents.userId, checkoutIntents.idempotencyKey] })
      .returning();

    if (inserted) {
      return { intent: inserted, replayed: false };
    }

    // Lost the race, or this is a straightforward retry. Either way the winner's row is the one
    // that owns the provider session, so the caller must answer from it rather than create a second.
    const existing = await executor.query.checkoutIntents.findFirst({ where: and(
      eq(checkoutIntents.userId, input.userId), eq(checkoutIntents.idempotencyKey, input.idempotencyKey),
    ) });
    if (!existing) {
      throw new Error("Checkout intent insert conflicted but no owning intent could be read back");
    }

    return { intent: existing, replayed: true };
  }

  async function attachCheckoutUrl(
    input: { id: string; checkoutUrl: string },
    executor: PlatformDbExecutor = deps.db,
  ) {
    return executor
      .update(checkoutIntents)
      .set({ checkoutUrl: input.checkoutUrl, updatedAt: new Date() })
      .where(eq(checkoutIntents.id, input.id));
  }

  async function markCreationUncertain(input: { id: string }, executor: PlatformDbExecutor = deps.db) {
    return executor
      .update(checkoutIntents)
      .set({ metadata: sql`coalesce(${checkoutIntents.metadata}, '{}'::jsonb) || '{"providerOutcome":"uncertain","providerAttempted":true}'::jsonb`, updatedAt: new Date() })
      .where(eq(checkoutIntents.id, input.id));
  }

  async function findByIdempotencyKey(userId: string, idempotencyKey: string) {
    return (await deps.db.query.checkoutIntents.findFirst({
      where: and(eq(checkoutIntents.userId, userId), eq(checkoutIntents.idempotencyKey, idempotencyKey)),
    })) ?? null;
  }

  async function findByReferenceId(referenceId: string) {
    return (await deps.db.query.checkoutIntents.findFirst({
      where: eq(checkoutIntents.referenceId, referenceId),
    })) ?? null;
  }

  async function markPending(input: { id: string; paymentId: string }, executor: PlatformDbExecutor = deps.db) {
    return executor
      .update(checkoutIntents)
      .set({
        status: "pending",
        paymentId: input.paymentId,
        updatedAt: new Date(),
      })
      .where(and(eq(checkoutIntents.id, input.id), eq(checkoutIntents.status, "pending")));
  }

  async function markCompleted(input: { id: string; paymentId: string }, executor: PlatformDbExecutor = deps.db) {
    const now = new Date();
    return executor
      .update(checkoutIntents)
      .set({
        status: "completed",
        paymentId: input.paymentId,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(checkoutIntents.id, input.id));
  }

  // Keep the key and provider reference across failures: the remote session may still be payable.
  async function markFailed(input: { id: string; paymentId?: string | null }, executor: PlatformDbExecutor = deps.db) {
    const now = new Date();
    return executor
      .update(checkoutIntents)
      .set({
        status: "failed",
        paymentId: input.paymentId ?? null,
        failedAt: now,
        updatedAt: now,
      })
      .where(and(eq(checkoutIntents.id, input.id), eq(checkoutIntents.status, "pending")));
  }

  /**
   * Bulk sibling of `markFailed` for the order reaper: one set-based UPDATE instead of a
   * find-then-update round trip per expired order. `paymentId` is deliberately left untouched -
   * the reaper only cancels orders that never acquired one.
   */
  async function failPendingByReferenceIds(referenceIds: readonly string[], executor: PlatformDbExecutor = deps.db) {
    if (referenceIds.length === 0) return { failed: 0 };
    const now = new Date();
    const failed = await executor
      .update(checkoutIntents)
      .set({
        status: "failed",
        failedAt: now,
        updatedAt: now,
      })
      .where(and(eq(checkoutIntents.status, "pending"), inArray(checkoutIntents.referenceId, [...referenceIds])))
      .returning({ id: checkoutIntents.id });

    return { failed: failed.length };
  }

  async function markExpired(input: { id: string }, executor: PlatformDbExecutor = deps.db) {
    return executor
      .update(checkoutIntents)
      .set({
        status: "expired",
        updatedAt: new Date(),
      })
      .where(and(eq(checkoutIntents.id, input.id), eq(checkoutIntents.status, "pending"),
        sql`${checkoutIntents.checkoutUrl} is null and coalesce(${checkoutIntents.metadata}->>'providerAttempted', 'false') <> 'true'`,
      ));
  }

  async function expireStalePending(input: { olderThan: Date }, executor: PlatformDbExecutor = deps.db) {
    const expired = await executor
      .update(checkoutIntents)
      .set({
        status: "expired",
        updatedAt: new Date(),
      })
      .where(and(eq(checkoutIntents.status, "pending"), lt(checkoutIntents.createdAt, input.olderThan),
        // Age does not prove that a remotely payable session has expired.
        sql`${checkoutIntents.checkoutUrl} is null and coalesce(${checkoutIntents.metadata}->>'providerAttempted', 'false') <> 'true'`,
      ))
      .returning({ id: checkoutIntents.id });

    return { expired: expired.length };
  }

  return {
    create,
    claim,
    attachCheckoutUrl,
    markCreationUncertain,
    findByIdempotencyKey,
    findByReferenceId,
    markPending,
    markCompleted,
    markFailed,
    failPendingByReferenceIds,
    markExpired,
    expireStalePending,
  };
}
