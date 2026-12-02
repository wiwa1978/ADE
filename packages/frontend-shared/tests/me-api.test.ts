import { describe, expect, it } from "vitest";

import { fixtureRequest } from "./support/api-payloads";

import { createMeApi } from "../src/me-api";

describe("createMeApi data export helpers", () => {
  it("calls the data export endpoints with encoded ids", async () => {
    const request = fixtureRequest();
    const me = createMeApi(request);

    await me.listDataExports();
    await me.createDataExport();
    await me.cancelDataExport("export/1");

    expect(request.mock.calls).toEqual([
      ["/me/data-exports"],
      ["/me/data-exports", { method: "POST" }],
      ["/me/data-exports/export%2F1", { method: "DELETE" }],
    ]);
  });
});

describe("createMeApi transaction helpers", () => {
  it("reads the basket, orders, order detail, and entitlements", async () => {
    const request = fixtureRequest();
    const me = createMeApi(request);

    await me.getTransactionBasket();
    await me.getTransactionOrders();
    await me.getTransactionOrder("order/1");
    await me.getTransactionEntitlements();

    expect(request.mock.calls).toEqual([
      ["/me/transaction-basket"],
      ["/me/transaction-orders"],
      ["/me/transaction-orders/order%2F1"],
      ["/me/transaction-entitlements"],
    ]);
  });

  it("mutates basket items with exact methods and JSON bodies", async () => {
    const request = fixtureRequest();
    const me = createMeApi(request);

    await me.upsertTransactionBasketItem("product/1", 3);
    await me.removeTransactionBasketItem("product/1");
    await me.clearTransactionBasket();

    expect(request.mock.calls).toEqual([
      ["/me/transaction-basket/items", { method: "PUT", body: JSON.stringify({ productKey: "product/1", quantity: 3 }) }],
      ["/me/transaction-basket/items/product%2F1", { method: "DELETE" }],
      ["/me/transaction-basket", { method: "DELETE" }],
    ]);
  });

  it("creates checkout with POST and no body", async () => {
    const request = fixtureRequest();
    const me = createMeApi(request);

    await expect(me.createTransactionCheckout()).resolves.toEqual({
      success: true,
      data: { checkoutUrl: "https://pay.test/order", orderId: "order-1" },
    });
    expect(request.mock.calls).toEqual([["/me/transaction-basket/checkout", { method: "POST" }]]);
  });
});
