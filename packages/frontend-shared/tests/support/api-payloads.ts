import { echoRequest, type EchoRequest } from "./echo-request";

/**
 * The api factories now parse every response, so a test that drives them needs payloads that a
 * real endpoint could have produced. These fixtures are the smallest such payloads; a test that
 * cares about a specific field overrides it locally rather than widening the shared fixture.
 */
function ok<T>(data: T) {
  return { success: true, data };
}

export const creditBalancePayload = {
  balance: 12.5,
  totalPurchased: 40,
  totalSpent: 27.5,
  totalPurchasedAmount: 99.9,
  totalPurchasedAmountExclVat: 82.56,
  totalVatPaid: 17.34,
  totalPurchases: 3,
};

export const creditTransactionPayload = {
  id: "txn-1",
  type: "purchase",
  amount: "10.00",
  balanceAfter: "12.50",
  description: "Starter pack",
  createdAt: "2026-01-02T03:04:05.000Z",
};

export const creditPurchasePayload = {
  id: "purchase-1",
  packageKey: "starter",
  credits: 100,
  bonusCredits: 10,
  priceExclVat: 2066,
  priceInclVat: 2500,
  paymentStatus: "completed",
  paymentId: "pay_123",
  createdAt: "2026-01-02T03:04:05.000Z",
};

export const subscriptionPaymentPayload = {
  id: "sub-payment-1",
  planKey: "pro",
  paymentStatus: "succeeded",
  paymentId: "pay_sub_123",
  priceExclVat: 4132,
  priceInclVat: 5000,
  vatAmount: 868,
  currency: "EUR",
  createdAt: "2026-01-02T03:04:05.000Z",
};

export const userSubscriptionPayload = {
  id: "subscription-1",
  userId: "user-1",
  planKey: "pro",
  providerSubscriptionId: "sub_123",
  dodoSubscriptionId: "sub_123",
  status: "active",
  cancelAtPeriodEnd: false,
  createdAt: "2026-01-02T03:04:05.000Z",
  updatedAt: "2026-01-02T03:04:05.000Z",
};

export const notificationPayload = {
  id: "notif-1",
  userId: "user-1",
  title: "Credits added",
  message: "10 credits have been added",
  type: "success",
  category: "billing",
  read: false,
  showAsBanner: false,
  bannerExpiresAt: null,
  createdAt: "2026-01-02T03:04:05.000Z",
  updatedAt: "2026-01-02T03:04:05.000Z",
  data: null,
};

export const applicationConfigPayload = {
  billing: {
    enabled: true,
    mode: "credits",
    creditSurfacesEnabled: true,
    subscriptionSurfacesEnabled: false,
    transactionSurfacesEnabled: false,
    catalog: { credits: [], subscriptions: [], transactions: [] },
  },
  features: { vouchers: true, discounts: false, notifications: true },
  ui: {
    notificationsDropdownLimit: 20,
    notificationsPollingIntervalMs: 30_000,
    deleteAccountCountdownSeconds: 10,
  },
};

export const dataExportSummaryPayload = {
  id: "export-1",
  status: "pending",
  fileName: null,
  fileSizeBytes: null,
  expiresAt: "2026-01-09T03:04:05.000Z",
  downloadedAt: null,
  failedReason: null,
  createdAt: "2026-01-02T03:04:05.000Z",
  updatedAt: "2026-01-02T03:04:05.000Z",
};

const transactionItemPayload = {
  id: "item-1",
  productKey: "product/1",
  quantity: 2,
  unitPrice: 1500,
  totalAmount: 3000,
  currency: "EUR",
  name: "Training plan",
};

export const transactionBasketPayload = {
  id: "basket-1",
  status: "draft",
  currency: "EUR",
  totalAmount: 3000,
  items: [transactionItemPayload],
};

export const transactionOrderPayload = {
  id: "order-1",
  status: "paid",
  currency: "EUR",
  subtotalAmount: 2479,
  taxAmount: 521,
  totalAmount: 3000,
  paymentId: "pay_order_1",
  createdAt: "2026-01-02T03:04:05.000Z",
  items: [transactionItemPayload],
};

export const transactionEntitlementPayload = {
  id: "3f1c9c62-4c2a-4d5e-9f2a-8d7c6b5a4e31",
  productKey: "product/1",
  status: "available",
  orderId: "order-1",
  createdAt: "2026-01-02T03:04:05.000Z",
};

type Route = [RegExp, (init: RequestInit | undefined) => unknown];

const routes: Route[] = [
  [/^\/me\/credits\/balance$/, () => ok(creditBalancePayload)],
  [/^\/me\/credits\/history\?/, () => ok([creditTransactionPayload])],
  [/^\/me\/credits\/purchases\?/, () => ok([creditPurchasePayload])],
  [/^\/me\/credits\/invoice$/, () => ({ success: true, invoiceUrl: "https://invoices.test/pay_123.pdf" })],
  [/^\/me\/notifications\?/, () => ok([notificationPayload])],
  [/^\/me\/notifications\/unread-count$/, () => ok({ count: 2 })],
  [/^\/me\/notifications\/active-banner$/, () => ok(notificationPayload)],
  [/^\/me\/notifications\/read-all$/, () => ok({ marked: true })],
  [/^\/me\/notifications\/[^/]+\/read$/, () => ok({ marked: true })],
  [/^\/me\/notifications\/[^/]+$/, () => ok({ deleted: true })],
  [/^\/me\/session$/, () => ok({ id: "user-1", role: "user", email: "user@test.dev" })],
  [/^\/me\/application-config$/, () => ok(applicationConfigPayload)],
  [
    /^\/me\/profile-address$/,
    () => ok({ street: "Main", number: "1", zipcode: "1000", town: "Brussels", countryId: "country-1" }),
  ],
  [/^\/me\/subscription$/, () => ok(userSubscriptionPayload)],
  [/^\/me\/subscription\/payments\?/, () => ok([subscriptionPaymentPayload])],
  [/^\/me\/subscription\/invoice$/, () => ({ success: true, invoiceUrl: "https://invoices.test/pay_sub_123.pdf" })],
  [/^\/me\/vouchers\/redeem$/, () => ({ success: true, creditsAdded: 10, newBalance: 22.5 })],
  [/^\/countries\?/, () => ok([{ id: "country-1", name: "Belgium", code: "BE", language: "nl" }])],
  [/^\/payments\/checkout$/, () => ({ success: true, data: { checkoutUrl: "https://pay.test/session" } })],
  [/^\/me\/customer-portal$/, () => ({ success: true, data: { portalUrl: "https://portal.test/session" } })],
  [
    /^\/me\/data-exports$/,
    (init) => (init?.method === "POST"
      ? ok({ ...dataExportSummaryPayload, downloadToken: "download-token" })
      : ok([dataExportSummaryPayload])),
  ],
  [/^\/me\/data-exports\/[^/]+$/, () => ok(dataExportSummaryPayload)],
  [/^\/me\/transaction-basket$/, () => ok(transactionBasketPayload)],
  [/^\/me\/transaction-basket\/items(\/|$)/, () => ok(transactionBasketPayload)],
  [/^\/me\/transaction-basket\/checkout$/, () => ok({ checkoutUrl: "https://pay.test/order", orderId: "order-1" })],
  [/^\/me\/transaction-orders$/, () => ok([transactionOrderPayload])],
  [/^\/me\/transaction-orders\/[^/]+$/, () => ok(transactionOrderPayload)],
  [/^\/me\/transaction-entitlements$/, () => ok([transactionEntitlementPayload])],
];

export function payloadFor(path: string, init?: RequestInit) {
  const route = routes.find(([pattern]) => pattern.test(path));
  if (!route) {
    throw new Error(`No fixture payload registered for ${path}`);
  }

  return route[1](init);
}

/** An `ApiRequest` spy that answers every known route with a payload the factories can parse. */
export function fixtureRequest(): EchoRequest {
  return echoRequest(payloadFor);
}
