import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import type { CapabilityDefinition, FeatureDefinition } from "@platform/module-contracts";

import { compileEntitlement, createEntitlementGate } from "../../src/composition/endpoint-entitlements";
import { compileFeatures } from "../../src/composition/features";
import { productCatalog } from "../../src/composition/product-definition";
import { productFeatures } from "../../src/composition/product-features";
import type { AppEnv } from "../../src/context";
import type { CapabilityService } from "../../src/modules/billing/capability-service";

const PRO = ["ProMonthly", "ProYearly"];
const catalog = { plans: PRO, products: ["starterContent", "premiumContent"] };

function capability(compiled: { capabilities: readonly CapabilityDefinition[] }, key: string) {
  return compiled.capabilities.find((definition) => definition.key === key);
}

function feature(overrides: Partial<FeatureDefinition>): FeatureDefinition {
  return {
    key: "demo.feature",
    name: "Demo",
    access: { free: "demo" },
    endpoints: [],
    ...overrides,
  };
}

describe("feature catalogue compilation", () => {
  it("turns a free feature into a default-allowed capability and free endpoints", () => {
    const compiled = compileFeatures([feature({
      access: { free: "the free hook" },
      endpoints: ["GET /api/v1/fitness"],
    })], catalog);

    expect(capability(compiled, "demo.feature")).toEqual({
      key: "demo.feature",
      defaultAccess: "allowed",
      consumption: "none",
    });
    expect(compiled.entitlements).toEqual([
      { method: "GET", path: "/api/v1/fitness", policy: { free: "the free hook" } },
    ]);
  });

  it("turns a subscription feature into a denied capability granted by those plans", () => {
    const compiled = compileFeatures([feature({
      access: { plans: PRO },
      endpoints: ["GET /api/v1/fitness/briefing"],
    })], catalog);

    expect(capability(compiled, "demo.feature")).toEqual({
      key: "demo.feature",
      defaultAccess: "denied",
      consumption: "none",
      grants: { plans: PRO },
    });
    expect(compiled.entitlements).toEqual([
      { method: "GET", path: "/api/v1/fitness/briefing", policy: { capability: "demo.feature" } },
    ]);
  });

  it("turns a one-off feature into an entitlement-granted capability", () => {
    const compiled = compileFeatures([feature({ access: { products: ["premiumContent"] } })], catalog);

    expect(capability(compiled, "demo.feature")).toEqual({
      key: "demo.feature",
      defaultAccess: "denied",
      consumption: "none",
      grants: { transactionProducts: ["premiumContent"] },
    });
  });

  it("turns a credits feature into a metered capability", () => {
    const compiled = compileFeatures([feature({ access: { credits: 3 } })], catalog);

    expect(capability(compiled, "demo.feature")).toEqual({
      key: "demo.feature",
      defaultAccess: "denied",
      consumption: "credits",
      creditCost: 3,
    });
  });

  it("lets a plan include a feature that everyone else pays credits for", () => {
    const compiled = compileFeatures([feature({ access: { plans: PRO, credits: 3 } })], catalog);

    expect(capability(compiled, "demo.feature")).toEqual({
      key: "demo.feature",
      defaultAccess: "denied",
      consumption: "credits",
      creditCost: 3,
      grants: { plans: PRO },
    });
  });

  it("rejects a feature that is both free and sold", () => {
    expect(() => compileFeatures([feature({ access: { free: "why", plans: PRO } })], catalog))
      .toThrow(/both free and paid/);
  });

  it("rejects a feature with no access rule at all", () => {
    expect(() => compileFeatures([feature({ access: {} })], catalog)).toThrow(/no access rule/);
  });

  it("rejects negative and fractional credit prices", () => {
    expect(() => compileFeatures([feature({ access: { credits: -1 } })], catalog)).toThrow(/nonnegative whole number/);
    expect(() => compileFeatures([feature({ access: { credits: 1.5 } })], catalog)).toThrow(/nonnegative whole number/);
  });

  it("rejects two features claiming the same endpoint", () => {
    expect(() => compileFeatures([
      feature({ key: "a", access: { free: "x" }, endpoints: ["GET /api/v1/fitness"] }),
      feature({ key: "b", access: { plans: PRO }, endpoints: ["GET /api/v1/fitness"] }),
    ], catalog)).toThrow(/claimed by both a and b/);
  });

  it("rejects a malformed endpoint declaration", () => {
    expect(() => compileFeatures([feature({ endpoints: ["/api/v1/fitness" as never] })], catalog))
      .toThrow(/malformed endpoint/);
  });

  // Renaming a plan in the catalog used to leave every grant naming the old key intact, and the
  // only symptom was paying subscribers being denied the feature at runtime.
  it("rejects a grant naming a plan the catalog does not sell", () => {
    expect(() => compileFeatures([feature({ access: { plans: ["ProMonthlyV2"] } })], catalog))
      .toThrow(/grants unknown plan ProMonthlyV2/);
  });

  it("rejects a grant naming a product the catalog does not sell", () => {
    expect(() => compileFeatures([feature({ access: { products: ["deluxeContent"] } })], catalog))
      .toThrow(/grants unknown product deluxeContent/);
  });
});
