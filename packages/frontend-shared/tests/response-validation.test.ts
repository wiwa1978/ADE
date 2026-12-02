import { describe, expect, it } from "vitest";

import { creditBalancePayload, subscriptionPaymentPayload, transactionOrderPayload } from "./support/api-payloads";
import { echoRequest } from "./support/echo-request";

import { createCreditsApi } from "../src/credits";
import { createMeApi } from "../src/me-api";

/**
 * Money-bearing endpoints used to be asserted (`as { success: boolean; data: T }`), so a drifting
 * or truncated payload reached components as `undefined` and rendered as `NaN`. These tests drive
 * the real factories through a stub `apiRequest` to prove the envelope is now parsed at the seam.
 */
function respondWith(payload: unknown) {
  return echoRequest(() => payload);
}

describe("credit balance response validation", () => {
  it("returns the parsed balance for a well-formed payload", async () => {
    const credits = createCreditsApi(respondWith({ success: true, data: creditBalancePayload }));

    await expect(credits.getBalance()).resolves.toEqual({ success: true, data: creditBalancePayload });
  });

  it("rejects a payload whose money field is missing instead of resolving with undefined", async () => {
    const { totalPurchasedAmount: _omitted, ...withoutRevenue } = creditBalancePayload;
    const credits = createCreditsApi(respondWith({ success: true, data: withoutRevenue }));

    await expect(credits.getBalance()).rejects.toThrow(/totalPurchasedAmount/);
  });

  it("rejects a payload whose money field is a string instead of coercing it", async () => {
    const credits = createCreditsApi(
      respondWith({ success: true, data: { ...creditBalancePayload, balance: "12.50" } }),
    );

    await expect(credits.getBalance()).rejects.toThrow(/balance/);
  });
});

describe("subscription payment response validation", () => {
  it("returns the parsed payment list for a well-formed payload", async () => {
    const me = createMeApi(respondWith({ success: true, data: [subscriptionPaymentPayload] }));

    const result = await me.getSubscriptionPayments(12);
    expect(result.data).toEqual([subscriptionPaymentPayload]);
    expect(result.data[0]?.priceInclVat).toBe(5000);
  });

  it("rejects a payment whose amount is missing", async () => {
    const { priceInclVat: _omitted, ...withoutTotal } = subscriptionPaymentPayload;
    const me = createMeApi(respondWith({ success: true, data: [withoutTotal] }));

    await expect(me.getSubscriptionPayments(12)).rejects.toThrow(/priceInclVat/);
  });

  it("rejects a payment whose amount has the wrong type", async () => {
    const me = createMeApi(
      respondWith({ success: true, data: [{ ...subscriptionPaymentPayload, vatAmount: "868" }] }),
    );

    await expect(me.getSubscriptionPayments(12)).rejects.toThrow(/vatAmount/);
  });
});

describe("transaction order response validation", () => {
  it("returns the parsed order for a well-formed payload", async () => {
    const me = createMeApi(respondWith({ success: true, data: transactionOrderPayload }));

    await expect(me.getTransactionOrder("order-1")).resolves.toEqual({
      success: true,
      data: transactionOrderPayload,
    });
  });

  it("rejects an order whose total is missing", async () => {
    const { totalAmount: _omitted, ...withoutTotal } = transactionOrderPayload;
    const me = createMeApi(respondWith({ success: true, data: withoutTotal }));

    await expect(me.getTransactionOrder("order-1")).rejects.toThrow(/totalAmount/);
  });

  it("rejects an error envelope that reached a success-only endpoint", async () => {
    const me = createMeApi(respondWith({ success: false, error: { code: "NOT_FOUND", message: "gone" } }));

    await expect(me.getTransactionOrder("order-1")).rejects.toThrow();
  });
});
