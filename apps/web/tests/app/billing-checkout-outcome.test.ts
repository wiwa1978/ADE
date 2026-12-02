import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));

vi.mock("@/lib/auth-session", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/services/credits", () => ({
  getCreditPurchases: vi.fn(),
}));

vi.mock("@/lib/api/me.server", () => ({
  getCountriesServer: vi.fn(),
  getCreditPurchasesServer: vi.fn(),
  getMyApplicationConfigServer: vi.fn(),
  getMySubscriptionPaymentsServer: vi.fn(),
  getMySubscriptionServer: vi.fn(),
  getMyTransactionBasketServer: vi.fn(),
  getMyTransactionEntitlementsServer: vi.fn(),
  getMyTransactionOrdersServer: vi.fn(),
  getUserProfileAddressServer: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/purchase-history", () => ({
  PurchaseHistory: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/credit-pricing", () => ({
  CreditPricing: vi.fn(),
}));

vi.mock("@/components/ui/separator", () => ({
  Separator: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/transaction-history", () => ({
  TableSkeleton: vi.fn(),
  TransactionHistory: vi.fn(),
}));

vi.mock("../../src/app/[locale]/(backend)/billing/client-wrapper", () => ({
  BillingClientWrapper: vi.fn(),
}));

vi.mock("../../src/app/[locale]/(backend)/billing/subscription-client-wrapper", () => ({
  SubscriptionBillingClientWrapper: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/subscription-status", () => ({
  SubscriptionStatus: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/subscription-history", () => ({
  SubscriptionHistory: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/subscription-pricing", () => ({
  SubscriptionPricing: vi.fn(),
}));

vi.mock("@/components/layout/backend/billing/transaction-billing-portal", () => ({
  TransactionBillingPortal: vi.fn(),
}));

import { getCheckoutOutcome } from "../../src/app/[locale]/(backend)/billing/page";
import BillingPage from "../../src/app/[locale]/(backend)/billing/page";
import { getCreditPurchasesServer, getMyApplicationConfigServer } from "../../src/lib/api/me.server";
import { getServerSession } from "../../src/lib/auth-session";

describe("billing checkout outcome", () => {
  it("returns success when the success query param is true", () => {
    expect(getCheckoutOutcome({ success: "true" })).toBe("success");
  });

  it("returns cancel when the cancel query param is true", () => {
    expect(getCheckoutOutcome({ cancel: "true" })).toBe("cancel");
  });

  it("uses the first query param value when repeated values are present", () => {
    expect(getCheckoutOutcome({ success: ["true", "false"] })).toBe("success");
    expect(getCheckoutOutcome({ cancel: ["true", "false"] })).toBe("cancel");
  });

  it("returns null when checkout outcome params are absent", () => {
    expect(getCheckoutOutcome({})).toBeNull();
  });

  it("does not fetch credit purchases in subscription billing mode", async () => {
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof getServerSession>>);
    vi.mocked(getMyApplicationConfigServer).mockResolvedValue({
      billing: {
        enabled: true,
        mode: "subscriptions",
        creditSurfacesEnabled: false,
        subscriptionSurfacesEnabled: true,
        transactionSurfacesEnabled: false,
        catalog: {
          credits: [],
          subscriptions: [{ key: "ProMonthly", price: 799, currency: "EUR", interval: "month" as const, popular: true, features: ["Advanced performance analytics"] }],
          transactions: [],
        },
      },
      features: {
        vouchers: false,
        discounts: false,
        notifications: true,
      },
      ui: {
        notificationsDropdownLimit: 5,
        notificationsPollingIntervalMs: 30_000,
        deleteAccountCountdownSeconds: 10,
      },
    });

    await BillingPage({ searchParams: Promise.resolve({}) });

    expect(getCreditPurchasesServer).not.toHaveBeenCalled();
  });
});
