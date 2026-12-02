import { CapabilityDomainError } from "./errors";
import { createReceiptRefundRequests, type ReceiptRefundState } from "./refund-requests";
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import {
  creditPurchases,
  creditTransactions,
  creditUsageEvents,
  user,
  userCredits,
} from "@platform/platform-db";
import type { PlatformDb, PlatformDbExecutor } from "@platform/platform-db";

import type { ConsumeCreditsRequest, ConsumeCreditsResponse } from "@platform/contracts/wire";
import type { CapabilityDefinition } from "@platform/module-contracts";

import { creditBillingConfig, creditPackages } from "../../config/billing";
import type { PaymentProvider } from "../payments/provider";

type CreditLedgerTransactionType = "purchase" | "usage" | "refund" | "bonus" | "admin_adjustment" | "voucher";
type CreditLedgerReferenceType = "payment" | "feature_usage" | "admin" | "bonus" | "voucher";

type ApplyCreditDeltaInput = {
  userId: string;
  amount: number;
  type: CreditLedgerTransactionType;
  description: string;
  referenceType?: CreditLedgerReferenceType;
  referenceId?: string;
  metadata?: Record<string, unknown>;
  allowNegativeBalance?: boolean;
  /** Only settled purchases and their promised bonuses may exceed the discretionary grant cap. */
  settledPurchase?: boolean;
  totalPurchasedDelta?: number;
  createdAt?: Date;
};

type ApplyCreditDeltaResult = {
  transactionId: string;
  balanceBefore: string;
  balanceAfter: string;
};

type CreditClawbackShortfall = {
  paymentId: string;
  userId: string;
  packageKey: string;
  reason: "refund" | "dispute";
  creditsReversed: number;
  creditsConsumedSinceGrant: number;
  balanceBefore: string;
  balanceAfter: string;
};

class DuplicateCreditConsumptionError extends CapabilityDomainError {
  constructor() {
    super("Duplicate credit consumption", "conflict");
    this.name = "DuplicateCreditConsumptionError";
  }
}

type BillingServiceDeps = {
  db: PlatformDb;
  paymentProvider: PaymentProvider;
  capabilities?: readonly CapabilityDefinition[];
  notifications: {
    createNotification: (input: {
      userId: string;
      title: string;
      message: string;
      type?: "info" | "warning" | "success" | "error";
      category: string;
      data?: Record<string, unknown>;
      showAsBanner?: boolean;
      bannerExpiresAt?: Date;
    }) => Promise<unknown>;
  };
  audit: {
    recordAuditEntry: (input: {
      action: string;
      outcome: "success" | "failure";
      actorId?: string | null;
      targetType?: string | null;
      targetId?: string | null;
      metadata?: unknown;
    }) => Promise<unknown>;
  };
};

type PaymentStatus = "completed" | "pending" | "failed" | "refunded";

const customerVisibleCreditPaymentStatuses = ["completed", "refunded"] as const satisfies readonly PaymentStatus[];

export function isCustomerVisibleCreditPaymentStatus(status: PaymentStatus) {
  return customerVisibleCreditPaymentStatuses.some((visibleStatus) => visibleStatus === status);
}

type PaymentSnapshot = {
  provider: string;
  customerId?: string;
  packageKey: string;
  priceExclVat: number;
  priceInclVat: number;
  vatAmount: number;
  currency: string;
};

function buildPaymentSnapshot(args: PaymentSnapshot): PaymentSnapshot {
  return {
    provider: args.provider,
    ...(args.customerId ? { customerId: args.customerId } : {}),
    packageKey: args.packageKey,
    priceExclVat: args.priceExclVat,
    priceInclVat: args.priceInclVat,
    vatAmount: args.vatAmount,
    currency: args.currency,
  };
}

export async function getOrInitializeCredits(db: PlatformDbExecutor, userId: string) {
  const existing = await db.query.userCredits.findFirst({
    where: (table, operators) => operators.eq(table.userId, userId),
  });

  if (existing) {
    return existing;
  }

  const [created] = await db
    .insert(userCredits)
    .values({
      userId,
      balance: "0",
      totalPurchased: "0",
      totalSpent: "0",
    })
    .onConflictDoNothing({ target: userCredits.userId })
    .returning();

  if (created) {
    return created;
  }

  const initialized = await db.query.userCredits.findFirst({
    where: (table, operators) => operators.eq(table.userId, userId),
  });
  if (!initialized) throw new Error("Credit balance could not be initialized");
  return initialized;
}

/**
 * The full credit picture for one account: the mutable balance row plus the completed-purchase
 * aggregate, in euros. This is the shape `creditBalanceSchema` describes, and it is shared by the
 * user-facing and admin endpoints so the two can never disagree about what a user has paid.
 */
export async function getCreditBalanceSummary(db: PlatformDbExecutor, userId: string) {
  const credits = await getOrInitializeCredits(db, userId);

  const [purchaseTotal] = await db
    .select({
      totalInclVat: sql<string>`COALESCE(SUM(${creditPurchases.priceInclVat}), 0)`,
      totalExclVat: sql<string>`COALESCE(SUM(${creditPurchases.priceExclVat}), 0)`,
      totalVat: sql<string>`COALESCE(SUM(${creditPurchases.vatAmount}), 0)`,
      count: count(),
    })
    .from(creditPurchases)
    .where(and(eq(creditPurchases.userId, userId), eq(creditPurchases.paymentStatus, "completed")));

  return {
    balance: Number(credits.balance),
    totalPurchased: Number(credits.totalPurchased),
    totalSpent: Number(credits.totalSpent),
    totalPurchasedAmount: Number(purchaseTotal?.totalInclVat ?? "0") / 100,
    totalPurchasedAmountExclVat: Number(purchaseTotal?.totalExclVat ?? "0") / 100,
    totalVatPaid: Number(purchaseTotal?.totalVat ?? "0") / 100,
    totalPurchases: purchaseTotal?.count ?? 0,
  };
}

export async function applyCreditDelta(db: PlatformDbExecutor, input: ApplyCreditDeltaInput): Promise<ApplyCreditDeltaResult> {
  await getOrInitializeCredits(db, input.userId);
  const now = input.createdAt ?? new Date();
  const balanceGuard = input.amount > 0
    ? input.settledPurchase ? sql`true` : sql`${userCredits.balance} + ${input.amount} <= ${creditBillingConfig.maxCredits}`
    : input.allowNegativeBalance
      ? sql`true`
      : sql`${userCredits.balance} + ${input.amount} >= 0`;

  const [updated] = await db
    .update(userCredits)
    .set({
      balance: sql`${userCredits.balance} + ${input.amount}`,
      totalPurchased: input.totalPurchasedDelta === undefined
        ? userCredits.totalPurchased
        : sql`${userCredits.totalPurchased} + ${input.totalPurchasedDelta}`,
      totalSpent: input.type === "usage" ? sql`${userCredits.totalSpent} + ${Math.abs(input.amount)}` : userCredits.totalSpent,
      updatedAt: now,
    })
    .where(and(eq(userCredits.userId, input.userId), balanceGuard))
    .returning({ balanceAfter: userCredits.balance });

  if (!updated) {
    throw new CapabilityDomainError(
      input.amount > 0
        ? `Cannot exceed maximum credits limit of ${creditBillingConfig.maxCredits}`
        : "Insufficient credits",
      "rejected",
    );
  }

  const balanceAfter = Number(updated.balanceAfter);
  const balanceBefore = balanceAfter - input.amount;

  const [transaction] = await db.insert(creditTransactions).values({
    userId: input.userId,
    type: input.type,
    amount: input.amount.toFixed(2),
    description: input.description,
    referenceType: input.referenceType,
    referenceId: input.referenceId,
    metadata: input.metadata,
    balanceAfter: balanceAfter.toFixed(2),
    createdAt: now,
  }).returning({ id: creditTransactions.id });

  return {
    transactionId: transaction.id,
    balanceBefore: balanceBefore.toFixed(2),
    balanceAfter: balanceAfter.toFixed(2),
  };
}

export function createBillingService(deps: BillingServiceDeps) {
  function clampLimit(limit: number, max = 100) {
    if (!Number.isFinite(limit)) {
      return Math.min(50, max);
    }

    return Math.min(Math.max(Math.trunc(limit), 1), max);
  }

  async function getCreditBalance(userId: string, executor: PlatformDbExecutor = deps.db) {
    return getOrInitializeCredits(executor, userId);
  }

  async function creditBalanceSummary(userId: string) {
    return getCreditBalanceSummary(deps.db, userId);
  }

  async function getCreditHistory(userId: string, limit = 50) {
    const normalizedLimit = clampLimit(limit);

    return deps.db
      .select()
      .from(creditTransactions)
      .where(eq(creditTransactions.userId, userId))
      .orderBy(desc(creditTransactions.createdAt))
      .limit(normalizedLimit);
  }

  async function getCreditPurchases(userId: string, limit = 50) {
    const normalizedLimit = clampLimit(limit);

    return deps.db
      .select({
        id: creditPurchases.id,
        packageKey: creditPurchases.packageKey,
        credits: creditPurchases.credits,
        bonusCredits: creditPurchases.bonusCredits,
        priceExclVat: creditPurchases.priceExclVat,
        priceInclVat: creditPurchases.priceInclVat,
        paymentSnapshot: creditPurchases.paymentSnapshot,
        paymentStatus: creditPurchases.paymentStatus,
        paymentId: creditPurchases.paymentId,
        createdAt: creditPurchases.createdAt,
      })
      .from(creditPurchases)
      .where(and(
        eq(creditPurchases.userId, userId),
        inArray(creditPurchases.paymentStatus, customerVisibleCreditPaymentStatuses),
      ))
      .orderBy(desc(creditPurchases.createdAt))
      .limit(normalizedLimit);
  }

  async function processCreditPurchase(
    userId: string,
    packageKey: string,
    paymentId: string,
    paymentStatus: PaymentStatus,
    providerCustomerId?: string,
    pricingData?: {
      priceExclVat: number;
      priceInclVat: number;
      vatAmount: number;
      currency: string;
    },
    snapshotData?: {
      provider?: string;
      customerId?: string;
      creditGrant?: { credits: number; bonus: number };
    },
  ) {
    const pkg = creditPackages.find((item) => item.key === packageKey);
    if (!pkg) {
      throw new Error(`Credit package not found: ${packageKey}`);
    }
    const creditPackage = pkg;

    const priceExclVat = pricingData?.priceExclVat ?? creditPackage.price;
    const priceInclVat = pricingData?.priceInclVat ?? creditPackage.price;
    const vatAmount = pricingData?.vatAmount ?? 0;
    const currency = pricingData?.currency ?? creditPackage.currency;
    const paymentSnapshot = buildPaymentSnapshot({
      provider: snapshotData?.provider ?? "dodo",
      customerId: snapshotData?.customerId ?? providerCustomerId,
      packageKey,
      priceExclVat,
      priceInclVat,
      vatAmount,
      currency,
    });

    const result = await deps.db.transaction(async (tx) => {
    const existingPurchase = await tx.query.creditPurchases.findFirst({ where: eq(creditPurchases.paymentId, paymentId) });
    // Pending receipts and checkout agreements retain the quantity originally sold.
    const creditGrant = existingPurchase
      ? { credits: existingPurchase.credits, bonus: existingPurchase.bonusCredits }
      : snapshotData?.creditGrant ?? { credits: creditPackage.credits, bonus: creditPackage.bonus };
    if (!Number.isSafeInteger(creditGrant.credits) || creditGrant.credits <= 0 || !Number.isSafeInteger(creditGrant.bonus) || creditGrant.bonus < 0) throw new Error("Invalid credit grant agreement");
    async function grantCredits(grantedAt: Date) {
      const baseCredits = creditGrant.credits;
      const bonusCredits = creditGrant.bonus;
      const packageLabel = packageKey.charAt(0).toUpperCase() + packageKey.slice(1);

      await applyCreditDelta(tx, {
        userId,
        amount: baseCredits,
        type: "purchase",
        settledPurchase: true,
        description: `Package: ${packageLabel}`,
        referenceType: "payment",
        referenceId: paymentId,
        totalPurchasedDelta: baseCredits,
        createdAt: grantedAt,
      });

      if (bonusCredits > 0) {
        await applyCreditDelta(tx, {
          userId,
          amount: bonusCredits,
          type: "bonus",
          settledPurchase: true,
          description: `Bonus credits for ${packageLabel}`,
          referenceType: "bonus",
          referenceId: paymentId,
          createdAt: new Date(grantedAt.getTime() + 1),
        });
      }

      return { credits: baseCredits + bonusCredits, amount: priceInclVat / 100, currency };
    }

    if (existingPurchase) {
      if (existingPurchase.userId !== userId) {
        throw new Error(`Payment ${paymentId} is already associated with another user`);
      }

      if (existingPurchase.creditsGrantedAt && paymentStatus !== "completed") {
        return { purchase: existingPurchase, notificationData: null };
      }

      const shouldGrantCredits = paymentStatus === "completed" && !existingPurchase.creditsGrantedAt;
      const grantedAt = shouldGrantCredits ? new Date() : existingPurchase.creditsGrantedAt;
      const nextProviderCustomerId = providerCustomerId ?? existingPurchase.providerCustomerId ?? existingPurchase.dodoCustomerId;
      const nextValues = {
        paymentStatus,
        providerCustomerId: nextProviderCustomerId,
        dodoCustomerId: nextProviderCustomerId,
        price: priceInclVat,
        priceExclVat,
        priceInclVat,
        vatAmount,
        currency,
        creditsGrantedAt: grantedAt,
        paymentSnapshot,
        updatedAt: new Date(),
      };

      let notificationData: { credits: number; amount: number; currency: string } | null = null;

      if (shouldGrantCredits && grantedAt) {
        const [claimed] = await tx
          .update(creditPurchases)
          .set(nextValues)
          .where(and(eq(creditPurchases.id, existingPurchase.id), isNull(creditPurchases.creditsGrantedAt)))
          .returning({ id: creditPurchases.id });

        if (!claimed) {
          const settled = await tx.query.creditPurchases.findFirst({
            where: eq(creditPurchases.id, existingPurchase.id),
          });
          return { purchase: settled ?? existingPurchase, notificationData: null };
        }

        notificationData = await grantCredits(grantedAt);
      } else if (existingPurchase.paymentStatus !== paymentStatus || providerCustomerId || pricingData) {
        await tx
          .update(creditPurchases)
          .set(nextValues)
          .where(eq(creditPurchases.id, existingPurchase.id));
      }

      const purchase = {
        ...existingPurchase,
        paymentStatus,
        providerCustomerId: nextProviderCustomerId,
        dodoCustomerId: nextProviderCustomerId,
        creditsGrantedAt: grantedAt,
        paymentSnapshot,
      };

      return { purchase, notificationData };
    }

    const creditsGrantedAt = paymentStatus === "completed" ? new Date() : null;

    const [purchase] = await tx
      .insert(creditPurchases)
      .values({
        userId,
        packageKey,
        credits: creditGrant.credits,
        bonusCredits: creditGrant.bonus,
        price: priceInclVat,
        priceExclVat,
        priceInclVat,
        vatAmount,
        currency,
        paymentId,
        providerCustomerId,
        dodoCustomerId: providerCustomerId,
        paymentStatus,
        creditsGrantedAt,
        paymentSnapshot,
      })
      .returning();

    let notificationData: { credits: number; amount: number; currency: string } | null = null;
    if (creditsGrantedAt) {
      notificationData = await grantCredits(creditsGrantedAt);
    }

    return { purchase, notificationData }; });

    if (result.notificationData) {
      await deps.notifications.createNotification({
        userId,
        title: "creditPurchaseSuccess.title",
        message: "creditPurchaseSuccess.message",
        type: "success",
        category: "billing",
        data: result.notificationData,
      }).catch(() => undefined);
    }

    return result.purchase;
  }

  async function reportClawbackShortfall(shortfall: CreditClawbackShortfall) {
    await deps.audit.recordAuditEntry({
      action: `billing.credits.clawback_shortfall.${shortfall.reason}`,
      outcome: "success",
      actorId: null,
      targetType: "credit_purchase",
      targetId: shortfall.paymentId,
      metadata: shortfall,
    }).catch(() => undefined);

    const operators = await deps.db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.role, "admin"), eq(user.banned, false)))
      .limit(50);

    await Promise.all(operators.map((operator) => deps.notifications.createNotification({
      userId: operator.id,
      title: "Credit clawback exceeded the available balance",
      message: `Reversing ${shortfall.creditsReversed} credits for payment ${shortfall.paymentId} left the balance at ${shortfall.balanceAfter} after ${shortfall.creditsConsumedSinceGrant} credits had already been consumed.`,
      type: "warning",
      category: "billing",
      data: { ...shortfall },
    }).catch(() => undefined)));
  }

  async function processCreditReversal(
    paymentId: string,
    reason: "refund" | "dispute",
    metadata: Record<string, string | undefined> = {},
  ) {
    const outcome = await deps.db.transaction(async (tx) => { const purchase = await tx.query.creditPurchases.findFirst({
      where: eq(creditPurchases.paymentId, paymentId),
    });

    if (!purchase) {
      throw new Error(`Payment ${paymentId} not found for ${reason}`);
    }

    const nextStatus = reason === "refund" ? "refunded" : "failed";

    if (!purchase.creditsGrantedAt) {
      await tx
        .update(creditPurchases)
        .set({ paymentStatus: nextStatus, updatedAt: new Date() })
        .where(eq(creditPurchases.id, purchase.id));
      return { purchase: { ...purchase, paymentStatus: nextStatus }, shortfall: null };
    }

    if (purchase.paymentStatus !== "completed") {
      return { purchase, shortfall: null };
    }

    const [claimed] = await tx
      .update(creditPurchases)
      .set({ paymentStatus: nextStatus, updatedAt: new Date() })
      .where(and(eq(creditPurchases.id, purchase.id), eq(creditPurchases.paymentStatus, "completed")))
      .returning({ id: creditPurchases.id });

    if (!claimed) {
      const settled = await tx.query.creditPurchases.findFirst({
        where: eq(creditPurchases.id, purchase.id),
      });
      return { purchase: settled ?? purchase, shortfall: null };
    }

    const [consumed] = await tx
      .select({ total: sql<string>`coalesce(sum(${creditUsageEvents.amount}), 0)` })
      .from(creditUsageEvents)
      .where(and(
        eq(creditUsageEvents.userId, purchase.userId),
        gte(creditUsageEvents.createdAt, purchase.creditsGrantedAt),
      ));

    const creditsConsumedSinceGrant = Number(consumed?.total ?? 0);
    const totalCredits = Number(purchase.credits) + Number(purchase.bonusCredits ?? 0);

    const reversal = await applyCreditDelta(tx, {
      userId: purchase.userId,
      amount: -totalCredits,
      type: reason === "refund" ? "refund" : "admin_adjustment",
      description: `${reason === "refund" ? "Refund" : "Dispute reversal"}: ${purchase.packageKey.charAt(0).toUpperCase() + purchase.packageKey.slice(1)}`,
      referenceType: "payment",
      referenceId: paymentId,
      metadata: { ...metadata, creditsConsumedSinceGrant: creditsConsumedSinceGrant.toFixed(2) },
      allowNegativeBalance: true,
      totalPurchasedDelta: -Number(purchase.credits),
    });

    const shortfall: CreditClawbackShortfall | null = Number(reversal.balanceAfter) < 0 || creditsConsumedSinceGrant > 0
      ? {
          paymentId,
          userId: purchase.userId,
          packageKey: purchase.packageKey,
          reason,
          creditsReversed: totalCredits,
          creditsConsumedSinceGrant,
          balanceBefore: reversal.balanceBefore,
          balanceAfter: reversal.balanceAfter,
        }
      : null;

    return { purchase: { ...purchase, paymentStatus: nextStatus }, shortfall }; });

    if (outcome.shortfall) {
      await reportClawbackShortfall(outcome.shortfall);
    }

    return outcome.purchase;
  }

  async function processCreditRefund(paymentId: string, refundId?: string) {
    return processCreditReversal(paymentId, "refund", { refundId });
  }

  async function createCreditRefund(input: { paymentId: string; reason?: string | null; actorUserId?: string }) {
    if (!deps.paymentProvider.createRefund) {
      throw new Error("Payment provider refund support is not configured");
    }

    const purchase = await deps.db.query.creditPurchases.findFirst({
      where: eq(creditPurchases.paymentId, input.paymentId),
    });

    if (!purchase) {
      throw new Error("Credit purchase not found");
    }

    if (purchase.paymentStatus !== "completed") {
      throw new Error("Only completed credit purchases can be refunded");
    }

    const requests = createReceiptRefundRequests(deps.db, "credits", deps.paymentProvider.name);
    const claim = await requests.claim(purchase.id);
    try {
      const refund = await deps.paymentProvider.createRefund({
        paymentId: purchase.paymentId, reason: input.reason ?? null,
        metadata: { initiated_by: "admin_api", user_id: purchase.userId, local_credit_purchase_id: purchase.id,
          billingMode: "credits", refund_attempt_id: claim.attemptId,
          ...(input.actorUserId ? { actor_user_id: input.actorUserId } : {}) },
        idempotencyKey: `credit-refund:${deps.paymentProvider.name}:${claim.attemptId}`,
      });
      const status = refund.status === "succeeded" || refund.status === "failed" ? refund.status : "pending";
      if (status === "succeeded") await processCreditRefund(purchase.paymentId, refund.refundId);
      await requests.record({ paymentId: purchase.paymentId, refundId: refund.refundId, attemptId: claim.attemptId, status });
      return { refund, purchase: await deps.db.query.creditPurchases.findFirst({ where: eq(creditPurchases.id, purchase.id) }) ?? purchase };
    } catch (error) {
      await requests.record({ paymentId: purchase.paymentId, attemptId: claim.attemptId, status: "uncertain" });
      throw error;
    }
  }

  async function recordRefundState(input: ReceiptRefundState) {
    return createReceiptRefundRequests(deps.db, "credits", deps.paymentProvider.name).record(input);
  }

  async function processCreditDisputeLoss(paymentId: string, disputeId?: string, disputeStatus?: string) {
    return processCreditReversal(paymentId, "dispute", { disputeId, disputeStatus });
  }

  async function getUserByEmail(email: string) {
    const rows = await deps.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    return rows[0] ?? null;
  }

  async function getUserById(userId: string) {
    const rows = await deps.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    return rows[0] ?? null;
  }

  async function getLatestProviderCustomerId(userId: string) {
    const [purchase] = await deps.db
      .select({
        providerCustomerId: creditPurchases.providerCustomerId,
        dodoCustomerId: creditPurchases.dodoCustomerId,
      })
      .from(creditPurchases)
      .where(and(eq(creditPurchases.userId, userId), isNotNull(creditPurchases.providerCustomerId)))
      .orderBy(desc(creditPurchases.createdAt))
      .limit(1);

    if (purchase?.providerCustomerId) {
      return purchase.providerCustomerId;
    }

    const [legacyPurchase] = await deps.db
      .select({ dodoCustomerId: creditPurchases.dodoCustomerId })
      .from(creditPurchases)
      .where(and(eq(creditPurchases.userId, userId), isNotNull(creditPurchases.dodoCustomerId)))
      .orderBy(desc(creditPurchases.createdAt))
      .limit(1);

    return legacyPurchase?.dodoCustomerId ?? null;
  }

  async function downloadInvoice(userId: string, paymentId: string) {
    const [purchase] = await deps.db
      .select({ paymentStatus: creditPurchases.paymentStatus })
      .from(creditPurchases)
      .where(and(eq(creditPurchases.paymentId, paymentId), eq(creditPurchases.userId, userId)))
      .limit(1);

    if (purchase?.paymentStatus !== "completed") {
      throw new Error("Invoice not found");
    }

    if (!deps.paymentProvider.getInvoice) {
      throw new Error("Payment provider invoice support is not configured");
    }

    const invoice = await deps.paymentProvider.getInvoice(paymentId);

    return {
      success: true as const,
      invoiceUrl: invoice.invoiceUrl,
    };
  }

  function creditCost(featureKey: string) {
    const capability = deps.capabilities?.find((definition) => definition.key === featureKey);
    if (capability?.consumption !== "credits" || capability.creditCost === undefined) {
      throw new CapabilityDomainError(`Credit-backed capability not found: ${featureKey}`, "rejected");
    }
    if (!Number.isFinite(capability.creditCost) || capability.creditCost <= 0) {
      throw new CapabilityDomainError(`Invalid credit cost for capability: ${featureKey}`, "rejected");
    }
    return capability.creditCost;
  }

  async function loadProcessedUsage(
    db: PlatformDbExecutor,
    userId: string,
    input: ConsumeCreditsRequest,
  ): Promise<ConsumeCreditsResponse | null> {
    const existing = await db.query.creditUsageEvents.findFirst({
      where: (table, operators) => operators.and(
        operators.eq(table.userId, userId),
        operators.eq(table.idempotencyKey, input.idempotencyKey),
      ),
    });

    if (!existing) {
      return null;
    }

    if (existing.featureKey !== input.featureKey) {
      throw new CapabilityDomainError("Idempotency key was already used for another capability", "conflict");
    }

    const [txRow] = await db.select({ balanceAfter: creditTransactions.balanceAfter })
      .from(creditTransactions)
      .where(eq(creditTransactions.id, existing.transactionId))
      .limit(1);

    const balanceAfter = txRow?.balanceAfter ?? "0";

    return {
      transactionId: existing.transactionId,
      idempotencyKey: existing.idempotencyKey,
      balanceBefore: (Number(balanceAfter) + Number(existing.amount)).toFixed(2),
      balanceAfter,
      alreadyProcessed: true,
    };
  }

  async function consumeCredits(userId: string, input: ConsumeCreditsRequest): Promise<ConsumeCreditsResponse> {
    const amount = creditCost(input.featureKey);

    try {
      return await deps.db.transaction(async (tx) => {
      // Serialize before checking replay, including a concurrent retry spending
      // the final balance. Checking before this lock can incorrectly reject it.
      await tx.execute(sql`select id from "user" where id = ${userId} for update`);
      const processed = await loadProcessedUsage(tx, userId, input);
      if (processed) {
        return processed;
      }

      const result = await applyCreditDelta(tx, {
        userId,
        amount: -amount,
        type: "usage",
        description: input.description ?? `Usage: ${input.featureKey}`,
        referenceType: "feature_usage",
        referenceId: input.idempotencyKey,
        metadata: { featureKey: input.featureKey, ...(input.metadata ?? {}) },
      });

      const [usageEvent] = await tx
        .insert(creditUsageEvents)
        .values({
          userId,
          featureKey: input.featureKey,
          idempotencyKey: input.idempotencyKey,
          amount: amount.toFixed(2),
          transactionId: result.transactionId,
          metadata: input.metadata,
        })
        .onConflictDoNothing({ target: [creditUsageEvents.userId, creditUsageEvents.idempotencyKey] })
        .returning({ id: creditUsageEvents.id });

      if (!usageEvent) {
        throw new DuplicateCreditConsumptionError();
      }

      return {
        transactionId: result.transactionId,
        idempotencyKey: input.idempotencyKey,
        balanceBefore: result.balanceBefore,
        balanceAfter: result.balanceAfter,
        alreadyProcessed: false,
      }; });
    } catch (error) {
      if (!(error instanceof DuplicateCreditConsumptionError)) {
        throw error;
      }

      const processed = await loadProcessedUsage(deps.db, userId, input);
      if (!processed) {
        throw new DuplicateCreditConsumptionError();
      }

      return processed;
    }
  }

  return {
    getCreditBalance,
    creditBalanceSummary,
    getCreditHistory,
    getCreditPurchases,
    processCreditPurchase,
    createCreditRefund,
    recordRefundState,
    processCreditRefund,
    processCreditDisputeLoss,
    getUserByEmail,
    getUserById,
    getLatestProviderCustomerId,
    getLatestDodoCustomerId: getLatestProviderCustomerId,
    downloadInvoice,
    consumeCredits,
  };
}

export type BillingService = ReturnType<typeof createBillingService>;
