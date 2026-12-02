import type { NormalizedPaymentEvent, PaymentEventHandler } from "@platform/payments-core";

import { subscriptionPlanForProductId, type creditPackages as CreditPackagesList } from "../../config/billing";
import { getBillingMode } from "../../lib/billing-mode";
import { logger } from "../../observability/logger";
import type { CheckoutIntentRecord, CheckoutIntentsService } from "./checkout-intents";
import { isProviderSubscriptionWebhookEvent } from "./subscription-webhooks";
import { readCheckoutPriceSnapshot } from "./checkout-pricing";

type CreditPackage = (typeof CreditPackagesList)[number];

export type PaymentEventDiscount = {
  code: string;
  type: "fixed" | "percentage";
  value: string;
};

export type PaymentEventHandlerDeps = {
  /** Product reaction to every verified payment event; a failure here never blocks billing fulfillment. */
  onPaymentEvent?: (event: NormalizedPaymentEvent) => Promise<void>;
  creditPackages: ReadonlyArray<CreditPackage>;
  billing: {
    getUserById: (userId: string) => Promise<{ id: string } | null>;
    processCreditPurchase: (
      userId: string,
      packageKey: string,
      paymentId: string,
      status: "completed" | "pending" | "failed",
      customerId: string | undefined,
      pricing: {
        priceExclVat: number;
        priceInclVat: number;
        vatAmount: number;
        currency: string;
      },
      snapshot: {
        provider: string;
        customerId?: string;
        creditGrant?: { credits: number; bonus: number };
      },
    ) => Promise<unknown>;
    processCreditRefund: (paymentId: string, refundId?: string) => Promise<unknown>;
    recordRefundState?: (input: { paymentId: string; refundId?: string; attemptId?: string; status: "failed" | "succeeded" }) => Promise<unknown>;
    processCreditDisputeLoss: (paymentId: string, disputeId?: string, disputeStatus?: string) => Promise<unknown>;
  };
  checkoutIntents?: CheckoutIntentsService;
  discounts?: {
    findByCode: (code: string) => Promise<PaymentEventDiscount | null>;
  };
  subscriptions?: {
    handleSubscriptionWebhook: (payload: unknown, context: { eventTimestamp: Date | null }) => Promise<void>;
    getUserSubscription?: (userId: string) => Promise<{ providerSubscriptionId: string | null } | null>;
    resolveSubscriptionProduct?: (userId: string, subscriptionId: string) => Promise<string | null>;
    recordSubscriptionPayment?: (input: {
      userId: string;
      planKey: string;
      paymentId: string;
      paymentStatus: "completed" | "pending" | "failed";
      providerCustomerId?: string | null;
      providerSubscriptionId?: string | null;
      dodoCustomerId?: string | null;
      dodoSubscriptionId?: string | null;
      pricing: {
        priceExclVat: number;
        priceInclVat: number;
        vatAmount: number;
        currency: string;
      };
    }) => Promise<unknown>;
    recordRefundState?: (input: { paymentId: string; refundId: string; status: string; amount?: number; currency?: string; attemptId?: string }) => Promise<unknown>;
    recordSubscriptionPaymentReversal?: (input: {
      paymentId: string;
      kind: "refund" | "dispute";
      referenceId?: string | null;
      reversalStatus?: string | null;
      amount?: number;
      currency?: string;
      partial?: boolean;
    }) => Promise<"reversed" | "already_reversed">;
  };
  transactions?: {
    handleTransactionPayment: (input: {
      userId: string;
      orderId: string;
      checkoutReferenceId: string;
      paymentId: string;
      paymentStatus: "completed" | "pending" | "failed";
      providerCustomerId?: string | null;
      currency: string;
      totalAmount: number;
      taxAmount: number;
      cartItems?: Array<{ productId: string; quantity: number }>;
    }) => Promise<unknown>;
    processTransactionRefund: (paymentId: string, refundId?: string) => Promise<unknown>;
    recordRefundState?: (input: { paymentId: string; refundId?: string; attemptId?: string; status: "failed" | "succeeded" }) => Promise<unknown>;
    processTransactionDispute: (paymentId: string, disputeId?: string, disputeStatus?: string) => Promise<unknown>;
  };
};

type PaymentEventOutcome =
  | "ignored"
  | "duplicate"
  | "subscription_synced"
  | "subscription_payment_recorded"
  | "subscription_renewal_recorded"
  | "subscription_refunded"
  | "subscription_dispute_reversed"
  | "credits_purchase_recorded"
  | "credits_refunded"
  | "credits_dispute_reversed"
  | "transaction_recorded"
  | "transaction_refunded"
  | "transaction_dispute_reversed"
  | "failed";

function productIdForProvider(product: { providerProductIds: Record<string, string> }, provider: string) {
  return product.providerProductIds[provider];
}

const DISPUTE_REVERSAL_EVENTS: Record<string, true> = {
  "dispute.accepted": true,
  "dispute.lost": true,
};

type LoadedCheckoutIntent = {
  service: CheckoutIntentsService | null;
  referenceId: string | null;
  intent: CheckoutIntentRecord | null;
};

type ValidatedCheckoutIntent = {
  service: CheckoutIntentsService;
  intent: CheckoutIntentRecord;
  duplicateCompleted: boolean;
};

function getWebhookDataPayload(raw: unknown) {
  if (typeof raw === "object" && raw !== null && "data" in raw) {
    return raw.data;
  }

  return {};
}

function getMetadataString(metadata: Record<string, string> | undefined, key: string) {
  return typeof metadata?.[key] === "string" ? metadata[key] : undefined;
}

function getCheckoutReferenceId(metadata: Record<string, string> | undefined) {
  return getMetadataString(metadata, "checkoutReferenceId") ?? getMetadataString(metadata, "referenceId");
}

function resolveBillingMode(metadata: Record<string, string> | undefined) {
  const declared = getMetadataString(metadata, "billingMode");
  return declared === "credits" || declared === "subscriptions" || declared === "transactions"
    ? declared
    : getBillingMode();
}

function paymentStatusForEventType(eventType: NormalizedPaymentEvent["eventType"]) {
  if (eventType === "payment.succeeded") return "completed" as const;
  return eventType === "payment.processing" ? ("pending" as const) : ("failed" as const);
}

function logPaymentEvent(event: NormalizedPaymentEvent, outcome: PaymentEventOutcome) {
  const entry = {
    providerEventId: event.providerEventId ?? null,
    paymentId: event.paymentId,
    userId: getMetadataString(event.metadata, "userId") ?? null,
    billingMode: resolveBillingMode(event.metadata),
    eventType: event.eventType,
    amount: event.totalAmount ?? null,
    currency: event.currency ?? null,
    outcome,
  };

  if (outcome === "failed") {
    logger.error(entry, "billing.payment_event");
    return;
  }

  logger.info(entry, "billing.payment_event");
}

async function loadCheckoutIntent(
  checkoutIntents: CheckoutIntentsService | undefined,
  event: NormalizedPaymentEvent,
): Promise<LoadedCheckoutIntent> {
  if (!checkoutIntents) {
    return { service: null, referenceId: null, intent: null };
  }

  const referenceId = getCheckoutReferenceId(event.metadata);
  if (!referenceId) {
    return { service: checkoutIntents, referenceId: null, intent: null };
  }

  return { service: checkoutIntents, referenceId, intent: await checkoutIntents.findByReferenceId(referenceId) };
}

function validateCheckoutIntent(args: {
  loaded: LoadedCheckoutIntent;
  event: NormalizedPaymentEvent;
  billingMode: "credits" | "subscriptions";
  userId: string;
  packageKey: string | null;
  planKey: string | null;
  productId: string;
}): ValidatedCheckoutIntent {
  const { service, referenceId, intent } = args.loaded;

  if (!service) {
    throw new Error(`Refusing payment ${args.event.paymentId}: checkout intent service is not configured.`);
  }

  if (!referenceId) {
    throw new Error(`Refusing payment ${args.event.paymentId}: checkout intent reference missing.`);
  }

  if (!intent) {
    throw new Error(`Refusing payment ${args.event.paymentId}: checkout intent ${referenceId} was not found.`);
  }

  if (intent.status === "completed" && intent.paymentId === args.event.paymentId) {
    return { service, intent, duplicateCompleted: true };
  }

  if (intent.status !== "pending" && intent.status !== "failed") {
    throw new Error(`Refusing payment ${args.event.paymentId}: checkout intent ${referenceId} is ${intent.status}.`);
  }

  const metadata = args.event.metadata;
  const metadataProductId = getMetadataString(metadata, "productId");
  const metadataDiscountCode = getMetadataString(metadata, "discountCode") ?? null;

  const validations: Array<[boolean, string]> = [
    [intent.userId === args.userId, "userId"],
    [intent.billingMode === args.billingMode, "billingMode"],
    [(intent.packageKey ?? null) === (args.packageKey ?? null), "packageKey"],
    [(intent.planKey ?? null) === (args.planKey ?? null), "planKey"],
    [metadataProductId === args.productId, "metadata.productId"],
    [intent.productId === args.productId, "productId"],
    [(intent.discountCode ?? null) === metadataDiscountCode, "discountCode"],
  ];

  const failed = validations.find(([ok]) => !ok);
  if (failed) {
    throw new Error(`Refusing payment ${args.event.paymentId}: checkout intent ${failed[1]} mismatch.`);
  }

  return { service, intent, duplicateCompleted: false };
}

async function markCheckoutIntentForPaymentStatus(args: {
  checkoutIntents: CheckoutIntentsService;
  intent: CheckoutIntentRecord;
  paymentId: string;
  paymentStatus: "completed" | "pending" | "failed";
}) {
  if (args.paymentStatus === "completed") {
    await args.checkoutIntents.markCompleted({ id: args.intent.id, paymentId: args.paymentId });
    return;
  }

  if (args.paymentStatus === "failed") {
    await args.checkoutIntents.markFailed({ id: args.intent.id, paymentId: args.paymentId });
    return;
  }

  await args.checkoutIntents.markPending({ id: args.intent.id, paymentId: args.paymentId });
}

/**
 * Assert the settled net amount against the immutable server-side checkout
 * agreement. Only legacy intents without an agreement use current catalog data.
 *
 * SECURITY: `discountCode` must come from the checkout intent row the API wrote
 * before redirecting, never from provider-echoed event metadata. The expected
 * snapshot is persisted before contacting the provider, so later catalog edits
 * or a changed discount cannot invalidate an already purchased price.
 */
async function assertSettlementAmount(args: {
  discounts?: PaymentEventHandlerDeps["discounts"];
  event: NormalizedPaymentEvent;
  catalogPrice: number;
  totalAmount: number;
  discountCode: string | null;
  intentMetadata?: unknown;
}) {
  const snapshot = readCheckoutPriceSnapshot(args.intentMetadata);
  if (snapshot) {
    if (snapshot.currency !== args.event.currency || snapshot.netAmount !== args.totalAmount
      || (snapshot.discount?.code ?? null) !== args.discountCode) {
      throw new Error(`Refusing payment ${args.event.paymentId}: payment does not match the checkout price agreement.`);
    }
    return;
  }
  let expected = args.catalogPrice;

  if (args.discountCode) {
    if (!args.discounts) {
      throw new Error(`Refusing payment ${args.event.paymentId}: discount resolution is not configured.`);
    }

    const discount = await args.discounts.findByCode(args.discountCode);
    if (!discount) {
      throw new Error(`Refusing payment ${args.event.paymentId}: discount code is not recognised.`);
    }

    if (discount.type !== "percentage") {
      throw new Error(`Refusing payment ${args.event.paymentId}: ${discount.type} discounts are not supported.`);
    }

    const basisPoints = Math.round(Number(discount.value) * 100);
    if (!Number.isFinite(basisPoints) || basisPoints <= 0 || basisPoints > 10_000) {
      throw new Error(`Refusing payment ${args.event.paymentId}: discount value is out of range.`);
    }

    expected = args.catalogPrice - Math.round((args.catalogPrice * basisPoints) / 10_000);
  }

  if (args.totalAmount !== expected) {
    throw new Error(
      `Refusing payment ${args.event.paymentId}: expected amount ${expected}, received ${args.totalAmount}.`,
    );
  }
}

/**
 * A subscription renewal arrives as a fresh payment id with no checkout intent
 * of its own — the hosted checkout only ever mints one. It is recognised by the
 * provider subscription id already recorded against the paying user, which is
 * server-side state the caller cannot influence.
 */
async function isKnownSubscriptionRenewal(
  subscriptions: PaymentEventHandlerDeps["subscriptions"],
  event: NormalizedPaymentEvent,
  userId: string,
) {
  if (!event.subscriptionId || !subscriptions?.getUserSubscription) {
    return false;
  }

  const existing = await subscriptions.getUserSubscription(userId);
  return existing?.providerSubscriptionId === event.subscriptionId;
}

/**
 * Build the payment event handler that turns a verified provider payment
 * webhook into a local billing mutation.
 *
 * SECURITY: this handler refuses any event that does not carry an authoritative
 * `metadata.userId` (bound at checkout-URL construction time). Without that
 * binding an attacker who knows a victim's customer email could replay or
 * forge a webhook and have credits applied to whatever account the email
 * resolves to. Mapping by `metadata.userId` makes the credited account a
 * direct function of the authenticated session that initiated the checkout.
 */
export function createPaymentEventHandler(deps: PaymentEventHandlerDeps): PaymentEventHandler {
  // Checkout gates govern new sales. Verified events must still settle historical agreements
  // after the storefront mode changes or new checkout is disabled.
  async function process(event: NormalizedPaymentEvent): Promise<PaymentEventOutcome> {
    if (isProviderSubscriptionWebhookEvent(event.eventType)) {
      await deps.subscriptions?.handleSubscriptionWebhook(
        {
          event_type: event.eventType,
          data: getWebhookDataPayload(event.raw),
        },
        { eventTimestamp: event.signatureTimestamp ?? null },
      );
      return "subscription_synced";
    }

    if (event.eventType === "refund.failed") {
      const mode = resolveBillingMode(event.metadata);
      if (mode !== "subscriptions") {
        const record = mode === "credits" ? deps.billing.recordRefundState : deps.transactions?.recordRefundState;
        if (!event.refundId || !record) throw new Error("Refund failure requires a configured state handler");
        await record({ paymentId: event.paymentId, refundId: event.refundId, attemptId: event.metadata?.refund_attempt_id, status: "failed" });
        return "ignored";
      }
      if (!event.refundId || !deps.subscriptions?.recordRefundState) throw new Error("Refund failure requires a configured state handler");
      await deps.subscriptions.recordRefundState({ paymentId: event.paymentId, refundId: event.refundId, status: "failed", attemptId: event.metadata?.refund_attempt_id });
      return "ignored";
    }

    if (event.eventType === "refund.succeeded" && resolveBillingMode(event.metadata) === "transactions") {
      if (event.refundIsPartial) {
        throw new Error(`Refusing payment ${event.paymentId}: partial transaction refunds require manual reconciliation.`);
      }
      if (!deps.transactions) {
        throw new Error(`Refusing payment ${event.paymentId}: transaction refund handler is not configured.`);
      }
      await deps.transactions.processTransactionRefund(event.paymentId, event.refundId);
      await deps.transactions.recordRefundState?.({ paymentId: event.paymentId, refundId: event.refundId, attemptId: event.metadata?.refund_attempt_id, status: "succeeded" });
      return "transaction_refunded";
    }

    if (event.eventType === "refund.succeeded") {
      const refundMode = resolveBillingMode(event.metadata);

      // Reversals must follow the billing mode that produced the payment. Falling through to the
      // credits branch under mode=subscriptions threw "Billing mode disabled: credits" and
      // dead-lettered every subscription refund after five retries.
      if (refundMode === "subscriptions") {
        const recordReversal = deps.subscriptions?.recordSubscriptionPaymentReversal;
        if (!recordReversal) {
          throw new Error(`Refusing payment ${event.paymentId}: subscription reversal handler is not configured.`);
        }

        const outcome = await recordReversal({
          paymentId: event.paymentId,
          kind: "refund",
          referenceId: event.refundId ?? null,
          ...(event.totalAmount !== undefined ? { amount: event.totalAmount } : {}),
          ...(event.currency ? { currency: event.currency } : {}),
          ...(event.refundIsPartial ? { partial: true } : {}),
        });
        return outcome === "already_reversed" ? "duplicate" : "subscription_refunded";
      }

      if (event.refundIsPartial) {
        throw new Error(`Refusing payment ${event.paymentId}: partial refunds require manual reconciliation.`);
      }

      await deps.billing.processCreditRefund(event.paymentId, event.refundId);
      await deps.billing.recordRefundState?.({ paymentId: event.paymentId, refundId: event.refundId, attemptId: event.metadata?.refund_attempt_id, status: "succeeded" });
      return "credits_refunded";
    }

    if (event.eventType.startsWith("dispute.")) {
      const disputeMode = resolveBillingMode(event.metadata);

      if (disputeMode === "transactions") {
        if (!DISPUTE_REVERSAL_EVENTS[event.eventType]) {
          return "ignored";
        }
        if (!deps.transactions) {
          throw new Error(`Refusing payment ${event.paymentId}: transaction dispute handler is not configured.`);
        }

        await deps.transactions.processTransactionDispute(event.paymentId, event.disputeId, event.disputeStatus);
        return "transaction_dispute_reversed";
      }

      if (disputeMode === "subscriptions") {
        if (!DISPUTE_REVERSAL_EVENTS[event.eventType]) {
          return "ignored";
        }

        const recordReversal = deps.subscriptions?.recordSubscriptionPaymentReversal;
        if (!recordReversal) {
          throw new Error(`Refusing payment ${event.paymentId}: subscription reversal handler is not configured.`);
        }

        const outcome = await recordReversal({
          paymentId: event.paymentId,
          kind: "dispute",
          referenceId: event.disputeId ?? null,
          reversalStatus: event.disputeStatus ?? null,
        });
        return outcome === "already_reversed" ? "duplicate" : "subscription_dispute_reversed";
      }

      if (!DISPUTE_REVERSAL_EVENTS[event.eventType]) {
        return "ignored";
      }

      await deps.billing.processCreditDisputeLoss(event.paymentId, event.disputeId, event.disputeStatus);
      return "credits_dispute_reversed";
    }

    if (
      event.eventType !== "payment.succeeded" &&
      event.eventType !== "payment.processing" &&
      event.eventType !== "payment.failed"
    ) {
      return "ignored";
    }

    const metadataUserId =
      typeof event.metadata?.userId === "string" ? event.metadata.userId : undefined;

    if (!metadataUserId) {
      throw new Error(
        `Refusing payment ${event.paymentId}: metadata.userId missing. Checkout URLs must bind userId.`,
      );
    }

    if (event.metadata?.billingMode === "transactions") {
      const orderId = getMetadataString(event.metadata, "orderId");
      const checkoutReferenceId = getCheckoutReferenceId(event.metadata);
      if (!orderId) throw new Error(`Refusing payment ${event.paymentId}: metadata.orderId missing.`);
      if (!checkoutReferenceId) throw new Error(`Refusing payment ${event.paymentId}: checkout intent reference missing.`);
      if (!event.currency) throw new Error(`Refusing payment ${event.paymentId}: currency missing.`);
      if (!Number.isSafeInteger(event.totalAmount) || event.totalAmount === undefined || event.totalAmount <= 0) {
        throw new Error(`Refusing payment ${event.paymentId}: invalid total amount.`);
      }
      if (!Number.isSafeInteger(event.taxAmount) || event.taxAmount === undefined || event.taxAmount < 0 || event.taxAmount > event.totalAmount) {
        throw new Error(`Refusing payment ${event.paymentId}: invalid tax amount.`);
      }

      const foundUser = await deps.billing.getUserById(metadataUserId);
      if (!foundUser) {
        throw new Error(
          `Refusing payment ${event.paymentId}: metadata.userId ${metadataUserId} did not resolve to a known user.`,
        );
      }

      if (!deps.transactions) {
        throw new Error(`Refusing payment ${event.paymentId}: transaction payment handler is not configured.`);
      }

      await deps.transactions.handleTransactionPayment({
        userId: foundUser.id,
        orderId,
        checkoutReferenceId,
        paymentId: event.paymentId,
        paymentStatus: paymentStatusForEventType(event.eventType),
        providerCustomerId: event.customerId ?? null,
        currency: event.currency,
        totalAmount: event.totalAmount,
        taxAmount: event.taxAmount,
        cartItems: event.cartItems,
      });
      return "transaction_recorded";
    }

    if (event.metadata?.billingMode === "subscriptions") {
      const loaded = await loadCheckoutIntent(deps.checkoutIntents, event);
      const isFirstPayment = Boolean(
        loaded.intent && ((loaded.intent.status === "pending" || loaded.intent.status === "failed") || loaded.intent.paymentId === event.paymentId),
      );
      // Subscription invoices may have a null cart. Initial checkout has an
      // immutable product binding; renewals resolve the owned provider contract.
      const productId = event.productId ?? (isFirstPayment ? loaded.intent?.productId
        : event.subscriptionId ? await deps.subscriptions?.resolveSubscriptionProduct?.(metadataUserId, event.subscriptionId) : undefined);
      const matchedPlan = subscriptionPlanForProductId(productId);
      if (!productId || !matchedPlan) {
        throw new Error(`Refusing payment ${event.paymentId}: unknown subscription plan.`);
      }
      const planKey = matchedPlan.key;

      if (!event.currency) {
        throw new Error(`Refusing payment ${event.paymentId}: currency missing.`);
      }

      if (!Number.isSafeInteger(event.totalAmount) || event.totalAmount === undefined || event.totalAmount < 0) {
        throw new Error(`Refusing payment ${event.paymentId}: invalid total amount.`);
      }

      if (!Number.isSafeInteger(event.taxAmount) || event.taxAmount === undefined || event.taxAmount < 0) {
        throw new Error(`Refusing payment ${event.paymentId}: invalid tax amount.`);
      }

      if (event.taxAmount > event.totalAmount) {
        throw new Error(`Refusing payment ${event.paymentId}: tax amount exceeds total amount.`);
      }

      const foundUser = await deps.billing.getUserById(metadataUserId);
      if (!foundUser) {
        throw new Error(
          `Refusing payment ${event.paymentId}: metadata.userId ${metadataUserId} did not resolve to a known user.`,
        );
      }

      if (event.currency !== matchedPlan.currency) {
        throw new Error(`Refusing payment ${event.paymentId}: expected ${matchedPlan.currency}, received ${event.currency}.`);
      }

      const recordSubscriptionPayment = deps.subscriptions?.recordSubscriptionPayment;
      if (!recordSubscriptionPayment) {
        throw new Error(`Refusing payment ${event.paymentId}: subscription payment handler is not configured.`);
      }

      const paymentStatus = paymentStatusForEventType(event.eventType);
      const payment = {
        userId: foundUser.id,
        planKey,
        paymentId: event.paymentId,
        paymentStatus,
        providerCustomerId: event.customerId ?? null,
        providerSubscriptionId: event.subscriptionId ?? null,
        dodoCustomerId: event.customerId ?? null,
        dodoSubscriptionId: event.subscriptionId ?? null,
        pricing: {
          priceExclVat: event.totalAmount - event.taxAmount,
          priceInclVat: event.totalAmount,
          vatAmount: event.taxAmount,
          currency: event.currency,
        },
      };

      if (!isFirstPayment && await isKnownSubscriptionRenewal(deps.subscriptions, event, foundUser.id)) {
        // A signed invoice for an owned recurring contract can include taxes,
        // prorations, and historical pricing. The current catalog is not its price.
        await recordSubscriptionPayment(payment);
        return "subscription_renewal_recorded";
      }

      const checkoutIntentValidation = validateCheckoutIntent({
        loaded,
        event,
        billingMode: "subscriptions",
        userId: foundUser.id,
        planKey,
        packageKey: null,
        productId,
      });

      if (checkoutIntentValidation.duplicateCompleted) {
        return "duplicate";
      }

      await assertSettlementAmount({
        discounts: deps.discounts,
        event,
        catalogPrice: matchedPlan.price,
        totalAmount: event.totalAmount - event.taxAmount,
        discountCode: checkoutIntentValidation.intent.discountCode,
        intentMetadata: checkoutIntentValidation.intent.metadata,
      });

      await recordSubscriptionPayment(payment);
      await markCheckoutIntentForPaymentStatus({
        checkoutIntents: checkoutIntentValidation.service,
        intent: checkoutIntentValidation.intent,
        paymentId: event.paymentId,
        paymentStatus,
      });
      return "subscription_payment_recorded";
    }

    const foundUser = await deps.billing.getUserById(metadataUserId);

    if (!foundUser) {
      throw new Error(
        `Refusing payment ${event.paymentId}: metadata.userId ${metadataUserId} did not resolve to a known user.`,
      );
    }

    let matchedPackage: CreditPackage | undefined;
    if (event.productId) {
      matchedPackage = deps.creditPackages.find((item) => productIdForProvider(item, event.provider) === event.productId);
      if (!matchedPackage) {
        throw new Error(`Unknown product id: ${event.productId}`);
      }
    }

    if (!event.currency) {
      throw new Error(`Refusing payment ${event.paymentId}: currency missing.`);
    }

    if (!Number.isSafeInteger(event.totalAmount) || event.totalAmount === undefined || event.totalAmount <= 0) {
      throw new Error(`Refusing payment ${event.paymentId}: invalid total amount.`);
    }

    if (!Number.isSafeInteger(event.taxAmount) || event.taxAmount === undefined || event.taxAmount < 0) {
      throw new Error(`Refusing payment ${event.paymentId}: invalid tax amount.`);
    }

    if (event.taxAmount > event.totalAmount) {
      throw new Error(`Refusing payment ${event.paymentId}: tax amount exceeds total amount.`);
    }

    const metadataPackageKey = getMetadataString(event.metadata, "packageKey");
    const packageForValidation = matchedPackage ?? deps.creditPackages.find((item) => item.key === metadataPackageKey);

    if (packageForValidation && event.currency !== packageForValidation.currency) {
      throw new Error(`Refusing payment ${event.paymentId}: expected ${packageForValidation.currency}, received ${event.currency}.`);
    }

    if (!event.productId) {
      throw new Error("Missing product id");
    }

    if (!matchedPackage) {
      throw new Error(`Unknown product id: ${event.productId}`);
    }

    const paymentStatus = paymentStatusForEventType(event.eventType);

    if (getMetadataString(event.metadata, "billingMode") !== "credits") {
      throw new Error(`Refusing payment ${event.paymentId}: metadata.billingMode mismatch.`);
    }

    if (metadataPackageKey !== matchedPackage.key) {
      throw new Error(`Refusing payment ${event.paymentId}: metadata.packageKey mismatch.`);
    }

    const checkoutIntentValidation = validateCheckoutIntent({
      loaded: await loadCheckoutIntent(deps.checkoutIntents, event),
      event,
      billingMode: "credits",
      userId: foundUser.id,
      packageKey: matchedPackage.key,
      planKey: null,
      productId: event.productId,
    });

    if (checkoutIntentValidation.duplicateCompleted) {
      return "duplicate";
    }

    await assertSettlementAmount({
      discounts: deps.discounts,
      event,
      catalogPrice: matchedPackage.price,
      totalAmount: event.totalAmount - event.taxAmount,
      discountCode: checkoutIntentValidation.intent.discountCode,
      intentMetadata: checkoutIntentValidation.intent.metadata,
    });

    const creditGrant = readCheckoutPriceSnapshot(checkoutIntentValidation.intent.metadata)?.creditGrant;
    await deps.billing.processCreditPurchase(
      foundUser.id,
      matchedPackage.key,
      event.paymentId,
      paymentStatus,
      event.customerId,
      {
        priceExclVat: event.totalAmount - event.taxAmount,
        priceInclVat: event.totalAmount,
        vatAmount: event.taxAmount,
        currency: event.currency,
      },
      {
        provider: event.provider,
        customerId: event.customerId,
        ...(creditGrant ? { creditGrant } : {}),
      },
    );
    await markCheckoutIntentForPaymentStatus({
      checkoutIntents: checkoutIntentValidation.service,
      intent: checkoutIntentValidation.intent,
      paymentId: event.paymentId,
      paymentStatus,
    });
    return "credits_purchase_recorded";
  }

  return async (event: NormalizedPaymentEvent) => {
    try {
      await deps.onPaymentEvent?.(event);
    } catch {
      // The product's reaction must not block authoritative billing fulfillment.
    }
    try {
      logPaymentEvent(event, await process(event));
    } catch (error) {
      logPaymentEvent(event, "failed");
      throw error;
    }
  };
}
