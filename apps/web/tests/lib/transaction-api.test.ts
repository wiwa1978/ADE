import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiRequest, serverApiRequest } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  serverApiRequest: vi.fn(),
}));

vi.mock("../../src/lib/api/client", () => ({ apiRequest }));
vi.mock("../../src/lib/api/client.server", () => ({ serverApiRequest }));

import {
  clearMyTransactionBasket,
  createMyTransactionCheckout,
  getMyTransactionBasket,
  getMyTransactionEntitlements,
  getMyTransactionOrder,
  getMyTransactionOrders,
  removeMyTransactionBasketItem,
  upsertMyTransactionBasketItem,
} from "../../src/lib/api/me";
import {
  getMyApplicationConfigForLayoutServer,
  getMyApplicationConfigServer,
  getMyTransactionBasketServer,
  getMyTransactionEntitlementsServer,
  getMyTransactionOrderServer,
  getMyTransactionOrdersServer,
} from "../../src/lib/api/me.server";

// The shared api factories parse every response against the wire contract, so these wrappers can
// only be driven with payloads a real endpoint could have produced. Each fixture is the smallest
// such payload for its route.
const basketItem = {
  id: "item-1",
  productKey: "product/1",
  quantity: 2,
  unitPrice: 1500,
  totalAmount: 3000,
  currency: "EUR",
  name: "Training plan",
};

const basket = { id: "basket-1", status: "draft", currency: "EUR", totalAmount: 3000, items: [basketItem] };

const order = {
  id: "order-1",
  status: "paid",
  currency: "EUR",
  subtotalAmount: 2479,
  taxAmount: 521,
  totalAmount: 3000,
  paymentId: "pay_order_1",
  createdAt: "2026-01-02T03:04:05.000Z",
  items: [basketItem],
};

const entitlement = {
  id: "3f1c9c62-4c2a-4d5e-9f2a-8d7c6b5a4e31",
  productKey: "product/1",
  status: "available",
  orderId: "order-1",
  createdAt: "2026-01-02T03:04:05.000Z",
};

const checkout = { checkoutUrl: "https://pay.test/order", orderId: "order-1" };

function payloadFor(path: string) {
  if (path.startsWith("/me/transaction-basket/checkout")) return { success: true, data: checkout };
  if (path.startsWith("/me/transaction-basket")) return { success: true, data: basket };
  if (path === "/me/transaction-orders") return { success: true, data: [order] };
  if (path.startsWith("/me/transaction-orders/")) return { success: true, data: order };
  if (path === "/me/transaction-entitlements") return { success: true, data: [entitlement] };
  throw new Error(`No fixture payload registered for ${path}`);
}

describe("transaction API wrappers", () => {
  beforeEach(() => {
    apiRequest.mockImplementation(async (path: string) => payloadFor(path));
    serverApiRequest.mockImplementation(async (path: string) => payloadFor(path));
  });

  it("unwraps client transaction reads", async () => {
    await expect(getMyTransactionBasket()).resolves.toEqual(basket);
    await expect(getMyTransactionOrders()).resolves.toEqual([order]);
    await expect(getMyTransactionOrder("order/1")).resolves.toEqual(order);
    await expect(getMyTransactionEntitlements()).resolves.toEqual([entitlement]);

    expect(apiRequest).toHaveBeenNthCalledWith(1, "/me/transaction-basket");
    expect(apiRequest).toHaveBeenNthCalledWith(2, "/me/transaction-orders");
    expect(apiRequest).toHaveBeenNthCalledWith(3, "/me/transaction-orders/order%2F1");
    expect(apiRequest).toHaveBeenNthCalledWith(4, "/me/transaction-entitlements");
  });

  it("preserves client mutation result envelopes", async () => {
    await expect(upsertMyTransactionBasketItem({ productKey: "product/1", quantity: 2 })).resolves.toEqual({ success: true, data: basket });
    await expect(removeMyTransactionBasketItem("product/1")).resolves.toEqual({ success: true, data: basket });
    await expect(clearMyTransactionBasket()).resolves.toEqual({ success: true, data: basket });
    await expect(createMyTransactionCheckout()).resolves.toEqual({ success: true, data: checkout });

    expect(apiRequest).toHaveBeenNthCalledWith(1, "/me/transaction-basket/items", {
      method: "PUT",
      body: JSON.stringify({ productKey: "product/1", quantity: 2 }),
    });
    expect(apiRequest).toHaveBeenNthCalledWith(2, "/me/transaction-basket/items/product%2F1", { method: "DELETE" });
    expect(apiRequest).toHaveBeenNthCalledWith(3, "/me/transaction-basket", { method: "DELETE" });
    expect(apiRequest).toHaveBeenNthCalledWith(4, "/me/transaction-basket/checkout", { method: "POST" });
  });

  it("unwraps server transaction reads", async () => {
    await expect(getMyTransactionBasketServer()).resolves.toEqual(basket);
    await expect(getMyTransactionOrdersServer()).resolves.toEqual([order]);
    await expect(getMyTransactionOrderServer("order/1")).resolves.toEqual(order);
    await expect(getMyTransactionEntitlementsServer()).resolves.toEqual([entitlement]);

    expect(serverApiRequest).toHaveBeenNthCalledWith(1, "/me/transaction-basket");
    expect(serverApiRequest).toHaveBeenNthCalledWith(2, "/me/transaction-orders");
    expect(serverApiRequest).toHaveBeenNthCalledWith(3, "/me/transaction-orders/order%2F1");
    expect(serverApiRequest).toHaveBeenNthCalledWith(4, "/me/transaction-entitlements");
  });

  // A response that does not match the contract must fail loudly rather than reach a component as
  // a half-typed object; this is the whole point of parsing in the shared client.
  it("rejects a transaction order whose money fields drifted", async () => {
    apiRequest.mockResolvedValue({ success: true, data: [{ ...order, totalAmount: "3000" }] });

    await expect(getMyTransactionOrders()).rejects.toThrow(/totalAmount/);
  });

  it("keeps strict config reads strict while layout config reads fail safely", async () => {
    const failure = new Error("config unavailable");
    serverApiRequest.mockRejectedValue(failure);

    await expect(getMyApplicationConfigServer()).rejects.toBe(failure);
    await expect(getMyApplicationConfigForLayoutServer()).resolves.toBeUndefined();
  });
});
