import "../../support/mock-billing-catalog";
import { describe, expect, it, vi } from "vitest";

import { createBillingService } from "../../../src/modules/billing/service";
import type { PaymentProvider } from "../../../src/modules/payments/provider";
import type { PlatformDb } from "@platform/platform-db";

/** Provider stub for a test that fails before the payment provider is reached. */
const unusedPaymentProvider: PaymentProvider = {
  name: "dodo",
  capabilities: {
    checkout: true,
    customerPortal: false,
    invoices: false,
    refunds: false,
    discounts: false,
    finance: {
      payments: false,
      subscriptions: false,
      refunds: false,
      ledger: false,
      discounts: false,
      products: false,
      disputes: false,
      payouts: false,
      paymentLineItems: false,
    },
  },
  createCheckoutUrl: vi.fn(),
};

describe("billing transactional behavior", () => {
  // Verifies transaction-level failures bubble up and do not emit post-commit side effects.
  it("propagates transaction failures and prevents side effects", async () => {
    const notifications = { createNotification: vi.fn() };
    const audit = { recordAuditEntry: vi.fn() };

    // Only `transaction` is reached before the failure, so the stub stands in for the executor.
    const db = {
      transaction: vi.fn(async () => {
        throw new Error("simulated transaction failure");
      }),
    } as unknown as PlatformDb;

    const service = createBillingService({
      db,
      paymentProvider: unusedPaymentProvider,
      notifications,
      audit,
    });

    await expect(service.processCreditPurchase("u1", "advanced", "pay_tx_fail", "completed")).rejects.toThrow(
      "simulated transaction failure",
    );
    expect(notifications.createNotification).not.toHaveBeenCalled();
    expect(audit.recordAuditEntry).not.toHaveBeenCalled();
  });
});
