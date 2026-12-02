import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DodoPayments from "dodopayments";

import { createDodoPaymentProvider } from "../../../src/modules/payments/providers/dodo";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const brand = url.endsWith("/pdt_subscription") ? "brnd_subscriptions"
      : url.endsWith("/pdt_credits") ? "brnd_credits" : "brnd_transaction";
    return Response.json({ brand_id: brand });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(["test_mode", "live_mode"] as const)("Dodo %s checkout product brands", (environment) => {
  describe.each(["credits", "subscriptions", "transactions"] as const)("%s", (mode) => {
    const brandId = `brnd_${environment}_${mode}`;
    const price = { price: 500, currency: "EUR", type: "one_time_price" };
    const create = vi.fn();
    const fetchProduct = vi.fn();
    let provider: ReturnType<typeof createDodoPaymentProvider>;

    beforeEach(() => {
      create.mockReset().mockResolvedValue({ checkout_url: "https://checkout.test/session/brand" });
      fetchProduct.mockReset().mockImplementation(async () => Response.json({ brand_id: brandId, price }));
      vi.stubGlobal("fetch", fetchProduct);
      const client = new DodoPayments({ bearerToken: "fixture", environment });
      vi.spyOn(client.checkoutSessions, "create").mockImplementation(create);
      provider = createDodoPaymentProvider({
        apiKey: "fixture",
        environment,
        appUrl: "https://app.test",
        brands: {
          credits: `brnd_${environment}_credits`,
          subscriptions: `brnd_${environment}_subscriptions`,
          transactions: `brnd_${environment}_transactions`,
        },
        client,
      });
    });

    function checkout() {
      return mode === "transactions"
        ? provider.createTransactionCheckoutUrl!({
          userId: "user-1", orderId: "order-1", referenceId: "brand-check",
          currency: "EUR", items: [
            { productId: "pdt_first", quantity: 2, amount: 500 },
            { productId: "pdt_second", quantity: 1, amount: 500 },
          ],
        })
        : provider.createCheckoutUrl({
          userId: "user-1", referenceId: "brand-check", billingMode: mode,
          currency: "EUR", productId: "pdt_first",
        });
    }

    it("permits matching brands and preserves checkout idempotency", async () => {
      await expect(checkout()).resolves.toBe("https://checkout.test/session/brand");
      const origin = environment === "live_mode" ? "https://live.dodopayments.com" : "https://test.dodopayments.com";
      expect(fetchProduct.mock.calls.map(([url]) => url)).toEqual(
        (mode === "transactions" ? ["pdt_first", "pdt_second"] : ["pdt_first"])
          .map((productId) => `${origin}/products/${productId}`),
      );
      expect(create).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ brand_id: brandId }),
        { maxRetries: 0, headers: { "Idempotency-Key": "checkout-session:brand-check" } },
      );
    });

    it.each([
      { label: "different", product: { brand_id: "brnd_other", price } },
      { label: "null", product: { brand_id: null, price } },
      { label: "missing", product: { price } },
      { label: "empty", product: { brand_id: "", price } },
    ])("rejects a $label brand before checkout creation and during contract verification", async ({ product }) => {
      fetchProduct.mockImplementation(async () => Response.json(product));
      const message = "Provider product brand differs from the configured checkout brand; checkout disabled until corrected";
      await expect(checkout()).rejects.toThrow(message);
      await expect(provider.verifyProductContract!({
        billingMode: mode, productId: "pdt_first", amount: 500, currency: "EUR",
      })).rejects.toThrow(message);
      expect(create).not.toHaveBeenCalled();
    });

    it("fails closed when product retrieval fails", async () => {
      fetchProduct.mockResolvedValue(new Response(null, { status: 503 }));
      await expect(checkout()).rejects.toThrow("Payment provider request failed");
      expect(create).not.toHaveBeenCalled();
    });

    if (mode === "transactions") {
      it("rejects a basket whose second product belongs to another brand", async () => {
        fetchProduct.mockImplementation(async (url: string) => Response.json({
          brand_id: url.endsWith("/pdt_second") ? "brnd_other" : brandId, price,
        }));
        await expect(checkout()).rejects.toThrow("Provider product brand differs from the configured checkout brand");
        expect(fetchProduct).toHaveBeenCalledTimes(2);
        expect(create).not.toHaveBeenCalled();
      });
    }
  });
});

describe("Dodo payment provider checkout sessions", () => {
  it("creates credit checkout sessions with the credits brand and fixed product price", async () => {
    const create = vi.fn().mockResolvedValue({ checkout_url: "https://checkout.test/session/credits" });
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: {
        credits: "brnd_credits",
        subscriptions: "brnd_subscriptions",
        transactions: "brnd_transactions",
      },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(Promise.resolve(provider.createCheckoutUrl({
      currency: "EUR",
      productId: "pdt_credits",
      userId: "user-1",
      billingMode: "credits",
      packageKey: "advanced",
      referenceId: "checkout-ref-1",
      discountCode: "SAVE10",
      customerEmail: "alice@example.com",
      billingAddress: {
        street: "Main",
        number: "12",
        zipcode: "1000",
        town: "Brussels",
        countryCode: "BE",
        countryName: "Belgium",
      },
      successUrl: "https://app.test/credits/success",
      cancelUrl: "https://app.test/credits/cancel",
    }))).resolves.toBe("https://checkout.test/session/credits");

    expect(create).toHaveBeenCalledWith({
      brand_id: "brnd_credits",
      billing_currency: "EUR",
      product_cart: [{ product_id: "pdt_credits", quantity: 1 }],
      customer: { email: "alice@example.com" },
      billing_address: {
        country: "BE",
        city: "Brussels",
        state: "Belgium",
        street: "Main 12",
        zipcode: "1000",
      },
      discount_code: "SAVE10",
      feature_flags: { allow_discount_code: false, allow_currency_selection: false },
      metadata: {
        billingMode: "credits",
        userId: "user-1",
        productId: "pdt_credits",
        referenceId: "checkout-ref-1",
        checkoutReferenceId: "checkout-ref-1",
        packageKey: "advanced",
        discountCode: "SAVE10",
      },
      return_url: "https://app.test/credits/success",
      cancel_url: "https://app.test/credits/cancel",
      short_link: false,
    }, { maxRetries: 0, headers: { "Idempotency-Key": "checkout-session:checkout-ref-1" } });
    expect(create.mock.calls[0]?.[0].product_cart[0]).not.toHaveProperty("amount");
  });

  it("creates subscription checkout sessions with the subscriptions brand and omits undefined metadata", async () => {
    const create = vi.fn().mockResolvedValue({ checkout_url: "https://checkout.test/session/subscriptions" });
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { subscriptions: "brnd_subscriptions" },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(Promise.resolve(provider.createCheckoutUrl({
      currency: "EUR",
      productId: "pdt_subscription",
      userId: "user-2",
      billingMode: "subscriptions",
      planKey: "starter",
    }))).resolves.toBe("https://checkout.test/session/subscriptions");

    expect(create).toHaveBeenCalledWith({
      brand_id: "brnd_subscriptions",
      billing_currency: "EUR",
      product_cart: [{ product_id: "pdt_subscription", quantity: 1 }],
      customer: undefined,
      billing_address: undefined,
      discount_code: undefined,
      feature_flags: { allow_discount_code: false, allow_currency_selection: false },
      metadata: {
        billingMode: "subscriptions",
        userId: "user-2",
        productId: "pdt_subscription",
        planKey: "starter",
      },
      return_url: "https://app.test/billing?success=true",
      cancel_url: "https://app.test/billing?cancel=true",
      short_link: false,
    }, { maxRetries: 0 });
    expect(Object.values(create.mock.calls[0]?.[0].metadata)).not.toContain(undefined);
  });

  it("fails before calling Dodo when the selected mode brand is missing", async () => {
    const create = vi.fn();
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { subscriptions: "brnd_subscriptions" },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(Promise.resolve(provider.createCheckoutUrl({
      currency: "EUR",
      productId: "pdt_credits",
      userId: "user-1",
      billingMode: "credits",
    }))).rejects.toThrow("Missing Dodo brand configuration for credits");
    expect(create).not.toHaveBeenCalled();
  });

  it("fails clearly when checkout sessions are unavailable", async () => {
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { credits: "brnd_credits" },
      client: null,
    });

    await expect(Promise.resolve(provider.createCheckoutUrl({
      currency: "EUR",
      productId: "pdt_credits",
      userId: "user-1",
      billingMode: "credits",
    }))).rejects.toThrow("Checkout sessions are not configured");
  });

  it("fails clearly when checkout sessions do not return a URL", async () => {
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { subscriptions: "brnd_subscriptions" },
      client: { checkoutSessions: { create: vi.fn().mockResolvedValue({ session_id: "cs_1" }) } } as any,
    });

    await expect(Promise.resolve(provider.createCheckoutUrl({
      currency: "EUR",
      productId: "pdt_subscription",
      userId: "user-1",
      billingMode: "subscriptions",
    }))).rejects.toThrow("Checkout session URL not available");
  });

  it("normalizes 4xx and non-4xx checkout errors with their causes", async () => {
    const rejected = Object.assign(new Error("422 Product missing"), { status: 422 });
    const unavailable = Object.assign(new Error("Dodo unavailable"), { status: 503 });
    const create = vi.fn().mockRejectedValueOnce(rejected).mockRejectedValueOnce(unavailable);
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { credits: "brnd_credits" },
      client: { checkoutSessions: { create } } as any,
    });
    const input = { currency: "EUR", productId: "pdt_credits", userId: "user-1", billingMode: "credits" as const };

    const clientError = await Promise.resolve(provider.createCheckoutUrl(input)).catch((error) => error);
    expect(clientError).toMatchObject({
      message: "Dodo checkout rejected the configured products",
      cause: rejected,
    });

    const serverError = await Promise.resolve(provider.createCheckoutUrl(input)).catch((error) => error);
    expect(serverError).toMatchObject({
      message: "Dodo checkout could not be created",
      cause: unavailable,
    });
  });
});

describe("Dodo payment provider transaction checkout", () => {
  it("creates checkout sessions with multiple product cart items", async () => {
    const create = vi.fn().mockResolvedValue({ session_id: "cs_1", checkout_url: "https://checkout.test/session/cs_1" });
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { transactions: "brnd_transaction" },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(provider.createTransactionCheckoutUrl!({
      userId: "user-1",
      orderId: "order-1",
      referenceId: "checkout-ref-1",
      customerEmail: "alice@example.com",
      currency: "EUR",
      cancelUrl: "https://app.test/billing?cancel=true",
      items: [
        { productId: "pdt_basic", quantity: 2, amount: 500 },
        { productId: "pdt_advanced", quantity: 1, amount: 1000 },
      ],
      billingAddress: null,
    })).resolves.toBe("https://checkout.test/session/cs_1");

    expect(create).toHaveBeenCalledWith({
      brand_id: "brnd_transaction",
      product_cart: [
        { product_id: "pdt_basic", quantity: 2, amount: 500 },
        { product_id: "pdt_advanced", quantity: 1, amount: 1000 },
      ],
      customer: { email: "alice@example.com" },
      billing_currency: "EUR",
      billing_address: undefined,
      discount_code: undefined,
      feature_flags: { allow_discount_code: false, allow_currency_selection: false },
      metadata: {
        billingMode: "transactions",
        userId: "user-1",
        orderId: "order-1",
        referenceId: "checkout-ref-1",
        checkoutReferenceId: "checkout-ref-1",
      },
      return_url: "https://app.test/billing?success=true",
      cancel_url: "https://app.test/billing?cancel=true",
      short_link: false,
    }, { maxRetries: 0, headers: { "Idempotency-Key": "checkout-session:checkout-ref-1" } });
  });

  it("maps billing addresses into checkout sessions", async () => {
    const create = vi.fn().mockResolvedValue({ session_id: "cs_1", checkout_url: "https://checkout.test/session/cs_1" });
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { transactions: "brnd_transaction" },
      client: { checkoutSessions: { create } } as any,
    });

    await provider.createTransactionCheckoutUrl!({
      userId: "user-1",
      orderId: "order-1",
      referenceId: "checkout-ref-1",
      currency: "EUR",
      items: [{ productId: "pdt_basic", quantity: 1, amount: 500 }],
      billingAddress: {
        street: "Main",
        number: "12",
        zipcode: "1000",
        town: "Brussels",
        countryCode: "BE",
        countryName: "Belgium",
      },
    });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      billing_address: {
        country: "BE",
        city: "Brussels",
        state: "Belgium",
        street: "Main 12",
        zipcode: "1000",
      },
    }), { maxRetries: 0, headers: { "Idempotency-Key": "checkout-session:checkout-ref-1" } });
  });

  it("fails clearly when checkout sessions do not return a URL", async () => {
    const create = vi.fn().mockResolvedValue({ session_id: "cs_1" });
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { transactions: "brnd_transaction" },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(provider.createTransactionCheckoutUrl!({
      userId: "user-1",
      orderId: "order-1",
      referenceId: "checkout-ref-1",
      currency: "EUR",
      items: [{ productId: "pdt_basic", quantity: 1, amount: 500 }],
      billingAddress: null,
    })).rejects.toThrow("Checkout session URL not available");
  });

  it("fails clearly when checkout sessions are unavailable", async () => {
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { transactions: "brnd_transaction" },
      client: null,
    });

    await expect(provider.createTransactionCheckoutUrl!({
      userId: "user-1",
      orderId: "order-1",
      referenceId: "checkout-ref-1",
      currency: "EUR",
      items: [{ productId: "pdt_basic", quantity: 1, amount: 500 }],
      billingAddress: null,
    })).rejects.toThrow("Checkout sessions are not configured");
  });

  it("normalizes provider checkout errors without exposing provider internals", async () => {
    const create = vi.fn().mockRejectedValue(Object.assign(new Error("422 Product missing"), {
      status: 422,
      error: { code: "INVALID_REQUEST_PARAMETERS", message: "Product pdt_missing does not exist" },
    }));
    const provider = createDodoPaymentProvider({
      apiKey: "test-key",
      environment: "test_mode",
      appUrl: "https://app.test",
      brands: { transactions: "brnd_transaction" },
      client: { checkoutSessions: { create } } as any,
    });

    await expect(provider.createTransactionCheckoutUrl!({
      userId: "user-1",
      orderId: "order-1",
      referenceId: "checkout-ref-1",
      currency: "EUR",
      items: [{ productId: "pdt_missing", quantity: 1, amount: 500 }],
      billingAddress: null,
    })).rejects.toThrow("Dodo checkout rejected the configured products");
  });
});
