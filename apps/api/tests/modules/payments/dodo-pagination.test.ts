import { afterEach, describe, expect, it, vi } from "vitest";
import { createDodoPaymentProvider } from "../../../src/modules/payments/providers/dodo";

afterEach(() => vi.unstubAllGlobals());

describe("Dodo finance pagination", () => {
  it.each([
    "listPayments", "listSubscriptions", "listRefunds", "listBalanceLedgerEntries",
    "listDiscounts", "listProducts", "listDisputes", "listPayouts",
  ] as const)("reads all pages through %s using the provider's page-number protocol", async (method) => {
    const pages: number[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.searchParams.has("cursor")).toBe(false);
      const page = Number(url.searchParams.get("page_number"));
      pages.push(page);
      const count = page <= 2 ? 100 : page === 3 ? 1 : 0;
      return Response.json({ items: Array.from({ length: count }, (_, i) => ({
        payment_id: `pay_${page}_${i}`, subscription_id: `sub_${page}_${i}`,
        refund_id: `ref_${page}_${i}`, id: `entry_${page}_${i}`,
        discount_id: `discount_${page}_${i}`, product_id: `product_${page}_${i}`,
        dispute_id: `dispute_${page}_${i}`, payout_id: `payout_${page}_${i}`,
      })) });
    }));
    const provider = createDodoPaymentProvider({ apiKey: "fixture", environment: "test_mode", appUrl: "https://app.test" });
    let cursor: string | undefined;
    let count = 0;
    do {
      const page = await provider.finance![method]!({ pageSize: 100, cursor });
      count += page.items.length;
      cursor = page.nextCursor ?? undefined;
      if (pages.length > 5) throw new Error("Pagination did not terminate");
    } while (cursor);
    expect(count).toBe(201);
    expect(pages).toEqual([1, 2, 3, 4]);
  });
});
