import "../support/mock-billing-catalog";
import { describe, expect, it } from "vitest";
import { paymentConfigSchema, providerProductIdsSchema, resolveProviderProductIds, validatePaymentCatalog } from "../../src/config/payment-policy";
import { compileProductBilling } from "../../src/composition/billing-config";
import json from "../support/billing-catalog.json";
import { productFeatureEndpoints } from "../../src/composition/product-features";

describe("JSON provider policy", () => {
  it.each(["credits", "subscriptions", "transactions"] as const)("validates the actual %s catalog without environment overrides", mode => {
    const compiled = compileProductBilling({ ...json, mode }, productFeatureEndpoints);
    expect(() => validatePaymentCatalog(compiled.billing)).not.toThrow();
  });
  it("never uses a sandbox string as a live product", () => {
    expect(resolveProviderProductIds({ dodo: "pdt_Sandbox" }, "test_mode")).toEqual({ dodo: "pdt_Sandbox" });
    expect(resolveProviderProductIds({ dodo: "pdt_Sandbox" }, "live_mode")).toEqual({});
    expect(resolveProviderProductIds({ dodo: { test_mode: "pdt_Sandbox", live_mode: "pdt_Live" } }, "live_mode")).toEqual({ dodo: "pdt_Live" });
    expect(() => resolveProviderProductIds({ dodo: { test_mode: "pdt_Same", live_mode: "pdt_Same" } }, "live_mode")).toThrow("must differ");
    expect(() => providerProductIdsSchema.parse({ dodo: "https://example.test" })).toThrow();
  });
  it("requires explicit live approval and configured brands/products", () => {
    expect(() => paymentConfigSchema.parse({ environment: "live_mode" })).toThrow("liveApproved");
    const policy = compileProductBilling({ ...json, payments: { environment: "live_mode", liveApproved: true, dodo: { live_mode: { brands: { subscriptions: "brnd_Live" } } } } }, productFeatureEndpoints);
    expect(() => validatePaymentCatalog(policy.billing)).toThrow("Missing live_mode Dodo product ID");
    policy.billing.payments.dodo.live_mode.brands = {};
    expect(() => validatePaymentCatalog(policy.billing)).toThrow("brands.subscriptions");
  });
  it("rejects an ID shared across offers and unknown historical plan aliases", () => {
    const source = structuredClone(json);
    source.transactions.starterContent.providerProductIds.dodo = source.creditPackages.starter.providerProductIds.dodo;
    expect(() => compileProductBilling(source, productFeatureEndpoints)).toThrow("unique across offers");
    const historical = structuredClone(json);
    historical.payments.dodo.test_mode.historicalProductIds = { pdt_Retired: "UnknownPlan" };
    expect(() => compileProductBilling(historical, productFeatureEndpoints)).toThrow("unknown plan");
  });
});
