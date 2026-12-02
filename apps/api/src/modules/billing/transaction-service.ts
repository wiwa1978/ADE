import { createReceiptRefundRequests, type ReceiptRefundState } from "./refund-requests";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";

import {
  transactionBasketItems,
  transactionBaskets,
  transactionEntitlements,
  transactionOrderItems,
  transactionOrders,
  type TransactionOrderStatus,
} from "@platform/platform-db";
import type { PlatformDb, PlatformDbTransaction } from "@platform/platform-db";
import { transactionProducts } from "../../config/billing";

import type { CreateCheckoutInput, PaymentProvider } from "../payments/provider";
import type { CheckoutIntentsService } from "./checkout-intents";

export type TransactionBasketLine = {
  productKey: string;
  quantity: number;
  unitPrice: number;
  currency: string;
};

export type TransactionAlertCode =
  | "billing.transaction.captured_payment_rejected"
  | "billing.transaction.reversal_after_consumption"
  | "billing.transaction.reversal_order_conflict";

export type TransactionAlertSink = (code: TransactionAlertCode, detail: Record<string, unknown>) => void;

type TransactionServiceDeps = {
  db: PlatformDb;
  paymentProvider: PaymentProvider;
  checkoutIntents: CheckoutIntentsService;
  alert: TransactionAlertSink;
};

type OrderItemForEntitlement = {
  id: string;
  productKey: string;
  quantity: number;
  metadata?: unknown;
};

type TransactionOrderLine = TransactionBasketLine & {
  product: ReturnType<typeof productForKey>;
  providerProductId: string;
};
type TransactionBasketRecord = typeof transactionBaskets.$inferSelect;
type TransactionBasketItemRecord = typeof transactionBasketItems.$inferSelect;
type TransactionOrderRecord = typeof transactionOrders.$inferSelect;
type TransactionOrderItemRecord = typeof transactionOrderItems.$inferSelect;

type TransactionPaymentAmounts = {
  paymentId: string;
  currency: string;
  totalAmount: number;
  taxAmount: number;
};

const POSTGRES_INTEGER_MAX = 2_147_483_647;
const BASKET_CLAIM_TTL_MS = 10 * 60 * 1000;
const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000;
const REAPER_BATCH_SIZE = 500;
const customerVisibleTransactionOrderStatuses = ["paid", "partially_refunded", "refunded"] as const satisfies readonly TransactionOrderStatus[];
const reversibleTransactionOrderStatuses = ["paid", "refund_pending"] as const satisfies readonly TransactionOrderStatus[];
const reversedTransactionOrderStatuses = ["refunded", "partially_refunded"] as const satisfies readonly TransactionOrderStatus[];

export function isCustomerVisibleTransactionOrderStatus(status: TransactionOrderStatus) {
  return customerVisibleTransactionOrderStatuses.some((visibleStatus) => visibleStatus === status);
}

function customerVisibleTransactionOrderCondition() {
  return inArray(transactionOrders.status, customerVisibleTransactionOrderStatuses);
}

export function createTransactionOrderProductId(orderId: string) {
  return `transaction-order:${orderId}`;
}

export function calculateTransactionBasketTotals(lines: TransactionBasketLine[]) {
  if (lines.length === 0) {
    throw new Error("Transaction basket is empty");
  }

  const currency = lines[0]!.currency;
  if (lines.some((line) => line.currency !== currency)) {
    throw new Error("Transaction basket cannot contain mixed currencies");
  }

  const subtotalAmount = lines.reduce((total, line) => total + line.unitPrice * line.quantity, 0);
  return { currency, subtotalAmount, taxAmount: 0, totalAmount: subtotalAmount };
}

export function expandEntitlementUnits(input: { orderItemId: string; quantity: number }) {
  return Array.from({ length: input.quantity }, (_, unitIndex) => ({ orderItemId: input.orderItemId, unitIndex }));
}

export function validateProviderCartItems(input: {
  expected: Array<{ providerProductId: string; quantity: number }>;
  received?: Array<{ productId: string; quantity: number }>;
}) {
  const normalize = (items: Array<{ productId?: string; providerProductId?: string; quantity: number }>) => items
    .map((item) => ({ productId: item.productId ?? item.providerProductId!, quantity: Number(item.quantity) }))
    .sort((a, b) => a.productId.localeCompare(b.productId));

  if (JSON.stringify(normalize(input.expected)) !== JSON.stringify(normalize(input.received ?? []))) {
    throw new Error("provider cart line items mismatch");
  }
}

function validatePaymentReplay(order: TransactionOrderRecord, input: TransactionPaymentAmounts) {
  const subtotalAmount = input.totalAmount - input.taxAmount;
  if (
    order.currency !== input.currency ||
    Number(order.subtotalAmount) !== subtotalAmount ||
    Number(order.taxAmount) !== input.taxAmount ||
    Number(order.totalAmount) !== input.totalAmount
  ) {
    throw new Error(`Refusing payment ${input.paymentId}: payment replay amounts mismatch.`);
  }
}

function validateTransactionPaymentAmounts(input: TransactionPaymentAmounts) {
  if (!Number.isSafeInteger(input.totalAmount) || input.totalAmount < 0 || input.totalAmount > POSTGRES_INTEGER_MAX) {
    throw new Error(`Refusing payment ${input.paymentId}: invalid total amount.`);
  }
  if (!Number.isSafeInteger(input.taxAmount) || input.taxAmount < 0 || input.taxAmount > POSTGRES_INTEGER_MAX || input.taxAmount > input.totalAmount) {
    throw new Error(`Refusing payment ${input.paymentId}: invalid tax amount.`);
  }

  const subtotalAmount = input.totalAmount - input.taxAmount;
  if (!Number.isSafeInteger(subtotalAmount) || subtotalAmount < 0 || subtotalAmount > POSTGRES_INTEGER_MAX) {
    throw new Error(`Refusing payment ${input.paymentId}: invalid subtotal amount.`);
  }
  return subtotalAmount;
}

function compatiblePaymentIdentity(paymentId: string) {
  return or(isNull(transactionOrders.paymentId), eq(transactionOrders.paymentId, paymentId));
}

function productForKey(productKey: string) {
  const product = transactionProducts.find((item) => item.key === productKey);
  if (!product) throw new Error("Unknown transaction product");
  if (!product.active) throw new Error("Transaction product is inactive");
  return product;
}

function providerProductId(product: { key: string; providerProductIds: Record<string, string> }, providerName: string) {
  const productId = product.providerProductIds[providerName];
  if (!productId) throw new Error(`No provider product configured for ${providerName}:${product.key}`);
  return productId;
}

function serializeBasket(basket: TransactionBasketRecord, items: TransactionBasketItemRecord[]) {
  const lines = items.map((item) => {
    const product = productForKey(item.productKey);
    const quantity = Number(item.quantity);
    return {
      id: item.id,
      productKey: item.productKey,
      quantity,
      unitPrice: product.price,
      totalAmount: product.price * quantity,
      currency: product.currency,
      name: product.name,
      description: product.description,
    };
  });

  return {
    id: basket.id,
    status: basket.status,
    currency: lines[0]?.currency ?? basket.currency ?? null,
    totalAmount: lines.reduce((total, line) => total + line.totalAmount, 0),
    items: lines,
  };
}

function metadataString(metadata: unknown, key: "name" | "description") {
  if (!metadata || typeof metadata !== "object") return undefined;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function serializeOrderItem(item: TransactionOrderItemRecord) {
  const product = transactionProducts.find((product) => product.key === item.productKey);
  return {
    id: item.id,
    productKey: item.productKey,
    quantity: Number(item.quantity),
    unitPrice: Number(item.unitPrice),
    totalAmount: Number(item.totalAmount),
    currency: item.currency,
    providerProductId: item.providerProductId ?? undefined,
    name: metadataString(item.metadata, "name") ?? product?.name ?? item.productKey,
    description: metadataString(item.metadata, "description") ?? product?.description,
  };
}

function serializeOrder(order: TransactionOrderRecord, items: TransactionOrderItemRecord[]) {
  return {
    id: order.id,
    status: order.status,
    currency: order.currency,
    subtotalAmount: Number(order.subtotalAmount),
    taxAmount: Number(order.taxAmount),
    totalAmount: Number(order.totalAmount),
    paymentId: order.paymentId ?? null,
    createdAt: order.createdAt instanceof Date ? order.createdAt.toISOString() : order.createdAt,
    items: items.map(serializeOrderItem),
  };
}

export function createTransactionService(deps: TransactionServiceDeps) {
  const alert = deps.alert;

  async function loadBasket(basket: TransactionBasketRecord) {
    const items = await deps.db.query.transactionBasketItems.findMany({ where: eq(transactionBasketItems.basketId, basket.id) });
    return serializeBasket(basket, items);
  }

  async function releaseExpiredBasketClaim(claim: TransactionBasketRecord) {
    const now = new Date();
    const expiresAt = new Date(claim.updatedAt).getTime() + BASKET_CLAIM_TTL_MS;
    if (!(now.getTime() >= expiresAt)) return undefined;

    try {
      const [restored] = await deps.db.update(transactionBaskets).set({ status: "draft", updatedAt: now }).where(and(
        eq(transactionBaskets.id, claim.id),
        eq(transactionBaskets.status, "abandoned"),
        lt(transactionBaskets.updatedAt, new Date(now.getTime() - BASKET_CLAIM_TTL_MS)),
        sql`not exists (select 1 from transaction_orders where basket_id = ${transactionBaskets.id})`,
      )).returning();
      return restored;
    } catch {
      return undefined;
    }
  }

  async function getOrCreateDraftBasket(userId: string) {
    const draftWhere = and(eq(transactionBaskets.userId, userId), eq(transactionBaskets.status, "draft"));
    const claimWhere = and(eq(transactionBaskets.userId, userId), eq(transactionBaskets.status, "abandoned"));

    const existing = await deps.db.query.transactionBaskets.findFirst({ where: draftWhere });
    if (existing) return loadBasket(existing);

    // "abandoned" is used as a short-lived checkout claim while the provider session is created.
    // Reusing it here prevents another draft basket from being created before failure restoration,
    // and a claim that outlived the provider call is handed back to the user as a draft.
    const claimed = await deps.db.query.transactionBaskets.findFirst({ where: claimWhere, orderBy: desc(transactionBaskets.updatedAt) });
    if (claimed) {
      const claimedBasket = await loadBasket(claimed);
      if (claimedBasket.items.length > 0) {
        const released = await releaseExpiredBasketClaim(claimed);
        if (released) return { ...claimedBasket, status: released.status };
        const racedDraft = await deps.db.query.transactionBaskets.findFirst({ where: draftWhere });
        return racedDraft ? loadBasket(racedDraft) : claimedBasket;
      }
    }

    let basket: TransactionBasketRecord | undefined;
    [basket] = await deps.db
      .insert(transactionBaskets)
      .values({ userId, status: "draft" })
      .onConflictDoNothing()
      .returning();
    basket ??= await deps.db.query.transactionBaskets.findFirst({ where: draftWhere });
    if (!basket) {
      const racedClaim = await deps.db.query.transactionBaskets.findFirst({ where: claimWhere, orderBy: desc(transactionBaskets.updatedAt) });
      if (racedClaim) {
        const racedBasket = await loadBasket(racedClaim);
        if (racedBasket.items.length > 0) return racedBasket;
      }
    }
    if (!basket) throw new Error("Transaction basket could not be created");
    return loadBasket(basket);
  }

  async function upsertBasketItem(userId: string, input: { productKey: string; quantity: number }) {
    const product = productForKey(input.productKey);
    const productId = providerProductId(product, deps.paymentProvider.name);
    const basket = await getOrCreateDraftBasket(userId);
    if (basket.status !== "draft") throw new Error("Transaction basket checkout is in progress");

    await deps.db.insert(transactionBasketItems).values({
      basketId: basket.id,
      productKey: product.key,
      quantity: input.quantity,
      unitPrice: product.price,
      currency: product.currency,
      metadata: { name: product.name, description: product.description, providerProductId: productId },
    }).onConflictDoUpdate({
      target: [transactionBasketItems.basketId, transactionBasketItems.productKey],
      set: {
        quantity: input.quantity,
        unitPrice: product.price,
        currency: product.currency,
        metadata: { name: product.name, description: product.description, providerProductId: productId },
        updatedAt: new Date(),
      },
    });

    return getOrCreateDraftBasket(userId);
  }

  async function removeBasketItem(userId: string, productKey: string) {
    const basket = await getOrCreateDraftBasket(userId);
    if (basket.status !== "draft") throw new Error("Transaction basket checkout is in progress");
    await deps.db.delete(transactionBasketItems).where(and(
      eq(transactionBasketItems.basketId, basket.id),
      eq(transactionBasketItems.productKey, productKey),
    ));
    return getOrCreateDraftBasket(userId);
  }

  async function clearBasket(userId: string) {
    const basket = await getOrCreateDraftBasket(userId);
    if (basket.status !== "draft") throw new Error("Transaction basket checkout is in progress");
    await deps.db.delete(transactionBasketItems).where(eq(transactionBasketItems.basketId, basket.id));
    return getOrCreateDraftBasket(userId);
  }

  async function checkoutBasket(input: {
    userId: string;
    customerEmail?: string | null;
    billingAddress?: CreateCheckoutInput["billingAddress"];
  }) {
    if (!deps.paymentProvider.createTransactionCheckoutUrl) {
      throw new Error("Transaction checkout is not configured for the active payment provider");
    }

    const checkoutData = await deps.db.transaction(async (tx) => { const basket = await tx.query.transactionBaskets.findFirst({
      where: and(eq(transactionBaskets.userId, input.userId), eq(transactionBaskets.status, "draft")),
    });
    if (!basket) throw new Error("Transaction basket is empty");
    
    const basketItems = await tx.query.transactionBasketItems.findMany({ where: eq(transactionBasketItems.basketId, basket.id) });
    if (basketItems.length === 0) throw new Error("Transaction basket is empty");
    
    const [claimedBasket] = await tx.update(transactionBaskets).set({ status: "abandoned", updatedAt: new Date() }).where(and(
      eq(transactionBaskets.id, basket.id),
      eq(transactionBaskets.status, "draft"),
    )).returning();
    if (!claimedBasket) throw new Error("Transaction basket is no longer draft");
    
      const orderLines: TransactionOrderLine[] = basketItems.map((item) => {
      const product = productForKey(item.productKey);
      return {
        product,
        productKey: product.key,
        quantity: Number(item.quantity),
        unitPrice: product.price,
        currency: product.currency,
        providerProductId: providerProductId(product, deps.paymentProvider.name),
      };
    });
    const totals = calculateTransactionBasketTotals(orderLines);
    
    const [order] = await tx.insert(transactionOrders).values({
      userId: input.userId,
      basketId: basket.id,
      status: "pending_payment",
      currency: totals.currency,
      subtotalAmount: totals.subtotalAmount,
      taxAmount: totals.taxAmount,
      totalAmount: totals.totalAmount,
      paymentProvider: deps.paymentProvider.name,
    }).returning();
    
    const insertedItems = await tx.insert(transactionOrderItems).values(orderLines.map((line) => ({
      orderId: order.id,
      productKey: line.productKey,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      totalAmount: line.unitPrice * line.quantity,
      currency: line.currency,
      providerProductId: line.providerProductId,
      fulfillmentType: "entitlement" as const,
      metadata: { name: line.product.name, description: line.product.description },
    }))).returning();
    
    const intent = await deps.checkoutIntents.create({
      userId: input.userId,
      billingMode: "transactions",
      productId: createTransactionOrderProductId(order.id),
      // Commit the provider-attempt fence before making the remote request.
      metadata: { orderId: order.id, providerAttempted: true },
    }, tx);
    
    await tx.update(transactionOrders).set({ checkoutReferenceId: intent.referenceId, updatedAt: new Date() }).where(eq(transactionOrders.id, order.id));
    
    return { basketId: basket.id, orderId: order.id, intent, totals, orderItems: insertedItems }; });

    try {
      const checkoutUrl = await deps.paymentProvider.createTransactionCheckoutUrl({
        userId: input.userId,
        orderId: checkoutData.orderId,
        referenceId: checkoutData.intent.referenceId,
        currency: checkoutData.totals.currency,
        customerEmail: input.customerEmail,
        billingAddress: input.billingAddress ?? null,
        items: checkoutData.orderItems.map((item) => ({
          productId: item.providerProductId,
          quantity: Number(item.quantity),
          amount: Number(item.unitPrice),
        })),
      });

      await deps.checkoutIntents.attachCheckoutUrl({ id: checkoutData.intent.id, checkoutUrl });
      await deps.db.update(transactionBaskets).set({ status: "converted", updatedAt: new Date() }).where(and(
        eq(transactionBaskets.id, checkoutData.basketId),
        eq(transactionBaskets.status, "abandoned"),
      ));

      return { checkoutUrl, orderId: checkoutData.orderId };
    } catch (error) {
      // A timeout can follow successful session creation, or even a settlement
      // webhook. Preserve the order and basket claim until provider evidence resolves it.
      await deps.checkoutIntents.markCreationUncertain({ id: checkoutData.intent.id });
      throw error;
    }
  }

  function alertCapturedPaymentRejected(
    order: TransactionOrderRecord,
    input: TransactionPaymentAmounts & { paymentStatus: "completed" | "pending" | "failed" },
    reason: "currency_mismatch" | "amount_mismatch",
    receivedSubtotal: number,
  ) {
    if (input.paymentStatus !== "completed") return;
    alert("billing.transaction.captured_payment_rejected", {
      reason,
      orderId: order.id,
      userId: order.userId,
      paymentId: input.paymentId,
      expectedCurrency: order.currency,
      receivedCurrency: input.currency,
      expectedSubtotal: Number(order.subtotalAmount),
      receivedSubtotal,
      receivedTaxAmount: input.taxAmount,
      receivedTotalAmount: input.totalAmount,
    });
  }

  async function handleTransactionPayment(input: {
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
  }) {
    const intent = await deps.checkoutIntents.findByReferenceId(input.checkoutReferenceId);
    if (!intent) throw new Error(`Refusing payment ${input.paymentId}: checkout intent ${input.checkoutReferenceId} was not found.`);
    if (intent.userId !== input.userId || intent.billingMode !== "transactions" || intent.productId !== createTransactionOrderProductId(input.orderId)) {
      throw new Error(`Refusing payment ${input.paymentId}: checkout intent mismatch.`);
    }

    return deps.db.transaction(async (tx) => { const order = await tx.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, input.orderId) });
    if (!order) throw new Error(`Refusing payment ${input.paymentId}: transaction order was not found.`);
    if (order.userId !== input.userId) throw new Error(`Refusing payment ${input.paymentId}: transaction order user mismatch.`);
    const subtotalAmount = validateTransactionPaymentAmounts(input);
    if (order.status === "paid" && order.paymentId === input.paymentId) {
      validatePaymentReplay(order, input);
    }
    if (order.currency !== input.currency) {
      alertCapturedPaymentRejected(order, input, "currency_mismatch", subtotalAmount);
      throw new Error(`Refusing payment ${input.paymentId}: expected ${order.currency}, received ${input.currency}.`);
    }
    if (subtotalAmount !== Number(order.subtotalAmount)) {
      alertCapturedPaymentRejected(order, input, "amount_mismatch", subtotalAmount);
      throw new Error(`Refusing payment ${input.paymentId}: transaction subtotal mismatch.`);
    }
    if (order.status === "pending_payment" && order.paymentId && order.paymentId !== input.paymentId) {
      throw new Error(`Refusing payment ${input.paymentId}: transaction order payment mismatch.`);
    }
    
    const orderItems = await tx.query.transactionOrderItems.findMany({ where: eq(transactionOrderItems.orderId, order.id) });
    validateProviderCartItems({ expected: orderItems, received: input.cartItems });
    
    if (order.status === "paid" && order.paymentId === input.paymentId) {
      return order;
    }
    if (order.status !== "pending_payment") {
      throw new Error(`Refusing payment ${input.paymentId}: transaction order is ${order.status}.`);
    }
    
    if (input.paymentStatus === "pending") {
      const [updatedOrder] = await tx.update(transactionOrders).set({
        paymentId: input.paymentId,
        providerCustomerId: input.providerCustomerId ?? null,
        subtotalAmount: Number(order.subtotalAmount),
        taxAmount: input.taxAmount,
        totalAmount: input.totalAmount,
        updatedAt: new Date(),
      }).where(and(
        eq(transactionOrders.id, order.id),
        eq(transactionOrders.status, "pending_payment"),
        compatiblePaymentIdentity(input.paymentId),
      )).returning();
      if (!updatedOrder) return handleChangedOrder(tx, input, "pending");
      await deps.checkoutIntents.markPending({ id: intent.id, paymentId: input.paymentId }, tx);
      return updatedOrder;
    }
    
    if (input.paymentStatus === "failed") {
      const [updatedOrder] = await tx.update(transactionOrders).set({
        status: "failed",
        paymentId: input.paymentId,
        subtotalAmount: Number(order.subtotalAmount),
        taxAmount: input.taxAmount,
        totalAmount: input.totalAmount,
        failedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(
        eq(transactionOrders.id, order.id),
        eq(transactionOrders.status, "pending_payment"),
        compatiblePaymentIdentity(input.paymentId),
      )).returning();
      if (!updatedOrder) return handleChangedOrder(tx, input, "failed");
      await deps.checkoutIntents.markFailed({ id: intent.id, paymentId: input.paymentId }, tx);
      return updatedOrder;
    }
    
    const now = new Date();
    const [updatedOrder] = await tx.update(transactionOrders).set({
      status: "paid",
      paymentId: input.paymentId,
      providerCustomerId: input.providerCustomerId ?? null,
      subtotalAmount: Number(order.subtotalAmount),
      taxAmount: input.taxAmount,
      totalAmount: input.totalAmount,
      paidAt: now,
      fulfilledAt: now,
      updatedAt: now,
    }).where(and(
      eq(transactionOrders.id, order.id),
      eq(transactionOrders.status, "pending_payment"),
      compatiblePaymentIdentity(input.paymentId),
    )).returning();
    if (!updatedOrder) return handleChangedOrder(tx, input, "completed");
    
    const entitlementRows = (orderItems as OrderItemForEntitlement[]).flatMap((item) => expandEntitlementUnits({
      orderItemId: item.id,
      quantity: Number(item.quantity),
    }).map((unit) => ({
      userId: order.userId,
      orderId: order.id,
      orderItemId: item.id,
      unitIndex: unit.unitIndex,
      productKey: item.productKey,
      status: "available" as const,
      sourcePaymentId: input.paymentId,
      metadata: item.metadata,
    })));
    
    if (entitlementRows.length > 0) {
      await tx.insert(transactionEntitlements).values(entitlementRows).onConflictDoNothing();
    }
    await deps.checkoutIntents.markCompleted({ id: intent.id, paymentId: input.paymentId }, tx);
    if (order.basketId) await tx.update(transactionBaskets).set({ status: "converted", updatedAt: now }).where(and(
      eq(transactionBaskets.id, order.basketId), eq(transactionBaskets.status, "abandoned"),
    ));
    return updatedOrder; });
  }

  async function handleChangedOrder(
    tx: PlatformDbTransaction,
    input: TransactionPaymentAmounts & { orderId: string },
    paymentStatus: "completed" | "pending" | "failed",
  ) {
    const changedOrder = await tx.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, input.orderId) });
    if (changedOrder?.status === "paid" && changedOrder.paymentId === input.paymentId) {
      validatePaymentReplay(changedOrder, input);
      return changedOrder;
    }
    if (paymentStatus === "pending" && changedOrder?.status === "pending_payment" && changedOrder.paymentId) {
      if (changedOrder.paymentId !== input.paymentId) {
        throw new Error(`Refusing payment ${input.paymentId}: transaction order payment mismatch.`);
      }
      validatePaymentReplay(changedOrder, input);
      return changedOrder;
    }
    throw new Error(`Refusing payment ${input.paymentId}: transaction order is ${changedOrder?.status ?? "missing"}.`);
  }

  async function applyProviderReversal(input: {
    paymentId: string;
    kind: "refund" | "dispute";
    referenceId: string | null;
    disputeStatus?: string;
  }) {
    return deps.db.transaction(async (tx) => {
      await tx.execute(sql`select id from transaction_orders where payment_id=${input.paymentId} for update`);
      const order = await tx.query.transactionOrders.findFirst({ where: eq(transactionOrders.paymentId, input.paymentId) });
      if (!order) throw new Error("Transaction order not found");
      if (reversedTransactionOrderStatuses.some((status) => status === order.status)) return order;
      if (!reversibleTransactionOrderStatuses.some((status) => status === order.status)) {
        throw new Error(input.kind === "refund"
          ? "Only paid transaction orders can be refunded"
          : "Only paid transaction orders can be charged back");
      }

      const entitlements = await tx.query.transactionEntitlements.findMany({
        where: eq(transactionEntitlements.orderId, order.id),
      });
      const consumedEntitlements = entitlements.filter((entitlement) => entitlement.status === "consumed");
      const now = new Date();

      await tx.update(transactionEntitlements).set({
        status: "refunded",
        refundedAt: now,
        updatedAt: now,
      }).where(and(
        eq(transactionEntitlements.orderId, order.id),
        eq(transactionEntitlements.status, "available"),
      ));

      if (consumedEntitlements.length > 0) {
        const reconciliation = JSON.stringify({
          reconciliation: {
            reason: `${input.kind}_after_consumption`,
            paymentId: input.paymentId,
            referenceId: input.referenceId,
            recordedAt: now.toISOString(),
          },
        });
        await tx.update(transactionEntitlements).set({
          metadata: sql`coalesce(${transactionEntitlements.metadata}, '{}'::jsonb) || ${reconciliation}::jsonb`,
          updatedAt: now,
        }).where(and(
          eq(transactionEntitlements.orderId, order.id),
          eq(transactionEntitlements.status, "consumed"),
        ));
        alert("billing.transaction.reversal_after_consumption", {
          kind: input.kind,
          orderId: order.id,
          userId: order.userId,
          paymentId: input.paymentId,
          referenceId: input.referenceId,
          disputeStatus: input.disputeStatus ?? null,
          consumedEntitlementIds: consumedEntitlements.map((entitlement) => entitlement.id),
        });
      }

      const [updatedOrder] = await tx.update(transactionOrders).set({
        status: consumedEntitlements.length > 0 ? "partially_refunded" : "refunded",
        updatedAt: now,
      }).where(and(
        eq(transactionOrders.id, order.id),
        inArray(transactionOrders.status, reversibleTransactionOrderStatuses),
      )).returning();
      if (updatedOrder) return updatedOrder;

      const changedOrder = await tx.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, order.id) });
      if (changedOrder && reversedTransactionOrderStatuses.some((status) => status === changedOrder.status)) {
        return changedOrder;
      }
      alert("billing.transaction.reversal_order_conflict", {
        kind: input.kind,
        orderId: order.id,
        paymentId: input.paymentId,
        referenceId: input.referenceId,
        observedStatus: changedOrder?.status ?? null,
      });
      throw new Error("Transaction order changed while the refund was processed");
    });
  }

  async function processTransactionRefund(paymentId: string, refundId?: string) {
    const order = await applyProviderReversal({ paymentId, kind: "refund", referenceId: refundId ?? null });
    return { ...order, refundId: refundId ?? null };
  }

  async function processTransactionDispute(paymentId: string, disputeId?: string, disputeStatus?: string) {
    const order = await applyProviderReversal({
      paymentId,
      kind: "dispute",
      referenceId: disputeId ?? null,
      disputeStatus,
    });
    return { ...order, disputeId: disputeId ?? null, disputeStatus: disputeStatus ?? null };
  }

  async function createTransactionRefund(input: { orderId: string; reason?: string | null; actorUserId?: string }) {
    if (!deps.paymentProvider.createRefund) {
      throw new Error("Payment provider refund support is not configured");
    }

    const requests = createReceiptRefundRequests(deps.db, "transactions", deps.paymentProvider.name);
    const claim = await requests.claim(input.orderId);
    try {
      const refund = await deps.paymentProvider.createRefund({
        paymentId: claim.paymentId, reason: input.reason ?? null,
        metadata: { initiated_by: "admin_api", user_id: claim.userId, local_transaction_order_id: claim.id,
          billingMode: "transactions", refund_attempt_id: claim.attemptId,
          ...(input.actorUserId ? { actor_user_id: input.actorUserId } : {}) },
        idempotencyKey: `transaction-refund:${deps.paymentProvider.name}:${claim.attemptId}`,
      });
      const status = refund.status === "succeeded" || refund.status === "failed" ? refund.status : "pending";
      if (status === "succeeded") await processTransactionRefund(claim.paymentId, refund.refundId);
      await requests.record({ paymentId: claim.paymentId, refundId: refund.refundId, attemptId: claim.attemptId, status });
      const order = await deps.db.query.transactionOrders.findFirst({ where: eq(transactionOrders.id, claim.id) });
      if (!order) throw new Error("Refund order disappeared during processing");
      return { refund, order };
    } catch (error) {
      await requests.record({ paymentId: claim.paymentId, attemptId: claim.attemptId, status: "uncertain" });
      throw error;
    }
  }

  async function recordRefundState(input: ReceiptRefundState) {
    return createReceiptRefundRequests(deps.db, "transactions", deps.paymentProvider.name).record(input);
  }


  async function listOrders(userId: string) {
    const orders = await deps.db.query.transactionOrders.findMany({
      where: and(eq(transactionOrders.userId, userId), customerVisibleTransactionOrderCondition()),
      orderBy: desc(transactionOrders.createdAt),
      limit: 50,
    });
    if (orders.length === 0) return [];

    const items = await deps.db.query.transactionOrderItems.findMany({
      where: inArray(transactionOrderItems.orderId, orders.map((order) => order.id)),
    });
    const itemsByOrderId = new Map<string, TransactionOrderItemRecord[]>();
    for (const item of items) {
      const orderItems = itemsByOrderId.get(item.orderId) ?? [];
      orderItems.push(item);
      itemsByOrderId.set(item.orderId, orderItems);
    }

    return orders.map((order) => serializeOrder(order, itemsByOrderId.get(order.id) ?? []));
  }

  async function getOrder(userId: string, orderId: string) {
    const order = await deps.db.query.transactionOrders.findFirst({
      where: and(
        eq(transactionOrders.id, orderId),
        eq(transactionOrders.userId, userId),
        customerVisibleTransactionOrderCondition(),
      ),
    });
    if (!order) return null;
    const items = await deps.db.query.transactionOrderItems.findMany({ where: eq(transactionOrderItems.orderId, order.id) });
    return serializeOrder(order, items);
  }

  async function listEntitlements(userId: string) {
    return deps.db.query.transactionEntitlements.findMany({
      where: eq(transactionEntitlements.userId, userId),
      orderBy: desc(transactionEntitlements.createdAt),
    });
  }

  async function consumeEntitlement(userId: string, entitlementId: string) {
    const now = new Date();
    return deps.db.transaction(async tx => {
    const [order] = await tx.execute<{ status: string }>(sql`select status from transaction_orders where id=(select order_id from transaction_entitlements where id=${entitlementId} and user_id=${userId}) for update`);
    if (order?.status !== "paid") throw new Error("Transaction entitlement is not available");
    const [entitlement] = await tx.update(transactionEntitlements).set({
      status: "consumed",
      consumedAt: now,
      updatedAt: now,
    }).where(and(
      eq(transactionEntitlements.id, entitlementId),
      eq(transactionEntitlements.userId, userId),
      eq(transactionEntitlements.status, "available"),
    )).returning();

    if (!entitlement) throw new Error("Transaction entitlement is not available");
    return entitlement;
    });
  }

  async function releaseStaleBasketClaims() {
    const cutoff = new Date(Date.now() - BASKET_CLAIM_TTL_MS);
    const stale = await deps.db.query.transactionBaskets.findMany({
      columns: { id: true },
      where: and(
        eq(transactionBaskets.status, "abandoned"),
        lt(transactionBaskets.updatedAt, cutoff),
        sql`not exists (select 1 from transaction_orders where basket_id = ${transactionBaskets.id})`,
      ),
      limit: REAPER_BATCH_SIZE,
    });

    if (stale.length === 0) return { released: 0 };

    // One conditional UPDATE for the whole batch instead of an update per row. The status and
    // TTL predicates are repeated here on purpose: they are what makes the release safe against a
    // concurrent checkout that re-claimed a basket between the select and this write.
    const released = await deps.db.update(transactionBaskets).set({ status: "draft", updatedAt: new Date() }).where(and(
      inArray(transactionBaskets.id, stale.map((claim) => claim.id)),
      eq(transactionBaskets.status, "abandoned"),
      lt(transactionBaskets.updatedAt, cutoff),
      sql`not exists (select 1 from transaction_orders where basket_id = ${transactionBaskets.id})`,
    )).returning({ id: transactionBaskets.id });

    return { released: released.length };
  }

  async function expireStalePendingOrders() {
    const expired = await deps.db.update(transactionOrders).set({
      status: "cancelled",
      updatedAt: new Date(),
    }).where(and(
      eq(transactionOrders.status, "pending_payment"),
      isNull(transactionOrders.paymentId),
      // A provider-bound order may still be payable, regardless of its age.
      isNull(transactionOrders.checkoutReferenceId),
      lt(transactionOrders.createdAt, new Date(Date.now() - PENDING_ORDER_TTL_MS)),
    )).returning({
      id: transactionOrders.id,
      checkoutReferenceId: transactionOrders.checkoutReferenceId,
    });

    const referenceIds = expired.flatMap((order) => order.checkoutReferenceId ? [order.checkoutReferenceId] : []);
    await deps.checkoutIntents.failPendingByReferenceIds(referenceIds);
    return { cancelled: expired.length };
  }

  return {
    getOrCreateDraftBasket,
    upsertBasketItem,
    removeBasketItem,
    clearBasket,
    checkoutBasket,
    handleTransactionPayment,
    createTransactionRefund,
    recordRefundState,
    processTransactionRefund,
    processTransactionDispute,
    releaseStaleBasketClaims,
    expireStalePendingOrders,
    listOrders,
    getOrder,
    listEntitlements,
    consumeEntitlement,
  };
}
