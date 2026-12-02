import { describe, expect, it } from "vitest";
import { compileProductBilling, type FeatureRegistration } from "../../src/composition/billing-config";

const registrations: FeatureRegistration[] = ["A", "B", "C", "D"].map(key => ({ key, endpoints: [`POST /features/${key}`] }));
function config() {
  return {
    version: 1, enabled: true, mode: "subscriptions", maxCredits: 100,
    features: { A: { name: "Feature A" }, B: { name: "Feature B", credits: 1 }, C: { name: "Feature C", credits: 5 }, D: { name: "Feature D" } },
    subscriptions: {
      Bronze: { price: 500, currency: "EUR", interval: "month", includes: ["A", "B"] },
      Silver: { price: 1000, currency: "EUR", interval: "month", inherits: ["Bronze"], includes: ["C"] },
    },
    creditPackages: { starter: { credits: 10, price: 500, currency: "EUR" } },
    transactions: { exportPack: { name: "Export access", price: 400, currency: "EUR", includes: ["C"] } },
  };
}

describe("single-file billing policy", () => {
  it.each(["subscriptions", "credits", "transactions"])("compiles %s from the same product-owned policy", mode => {
    const compiled = compileProductBilling({ ...config(), mode }, registrations);
    const access = Object.fromEntries(compiled.features.map(feature => [feature.key, feature.access]));
    expect(compiled.billing.mode).toBe(mode);
    expect(access.A).toEqual({ plans: ["Bronze", "Silver"] });
    expect(access.B).toEqual({ plans: ["Bronze", "Silver"], credits: 1 });
    expect(access.C).toEqual({ plans: ["Silver"], products: ["exportPack"], credits: 5 });
    expect(access.D).toEqual({ deny: "Not included in any configured offer" });
    expect(compiled.billing.subscriptions[1]?.features).toEqual(["Feature A", "Feature B", "Feature C"]);
  });

  it("makes one JSON cost edit change the enforced credit cost", () => {
    const source = config(); source.features.C.credits = 7;
    expect(compileProductBilling(source, registrations).catalog.capabilities.find(feature => feature.key === "C")?.creditCost).toBe(7);
  });

  it("makes zero-cost features available in credits mode without opening subscription or transaction access", () => {
    const source = config(); source.features.C.credits = 0;
    const policy = (mode: string) => compileProductBilling({ ...source, mode }, registrations).features.find(feature => feature.key === "C")!.access;
    expect(policy("credits")).toEqual({ plans: ["Silver"], products: ["exportPack"], credits: 0 });
    expect(policy("subscriptions")).toEqual({ plans: ["Silver"], products: ["exportPack"] });
    expect(policy("transactions")).toEqual({ plans: ["Silver"], products: ["exportPack"] });
  });

  it.each([
    ["unknown feature", (c: ReturnType<typeof config>) => { c.subscriptions.Bronze.includes.push("typo"); }],
    ["unknown parent", (c: ReturnType<typeof config>) => { c.subscriptions.Silver.inherits = ["typo"]; }],
    ["cycle", (c: ReturnType<typeof config>) => { Object.assign(c.subscriptions.Bronze, { inherits: ["Silver"] }); }],
    ["duplicate include", (c: ReturnType<typeof config>) => { c.subscriptions.Bronze.includes.push("A"); }],
    ["conflicting free grant", (c: ReturnType<typeof config>) => { Object.assign(c.features.A, { free: "everyone" }); }],
    ["negative credit cost", (c: ReturnType<typeof config>) => { c.features.C.credits = -1; }],
    ["fractional money", (c: ReturnType<typeof config>) => { c.creditPackages.starter.price = 1.5; }],
    ["unaffordable feature", (c: ReturnType<typeof config>) => { c.features.C.credits = 101; }],
    ["oversized package", (c: ReturnType<typeof config>) => { c.creditPackages.starter.credits = 101; }],
    ["misspelled field", (c: ReturnType<typeof config>) => { Object.assign(c.features.C, { credit: 5 }); }],
  ] as const)("rejects %s", (_label, change) => {
    const source = config(); change(source);
    expect(() => compileProductBilling(source, registrations)).toThrow();
  });

  it("rejects omitted registrations and orphan billing features", () => {
    expect(() => compileProductBilling(config(), registrations.slice(1))).toThrow(/unregistered/);
    expect(() => compileProductBilling(config(), [...registrations, { key: "E", endpoints: [] }])).toThrow(/missing feature/);
  });
  it("rejects credits on a response-only feature with no metered operation", () => {
    expect(() => compileProductBilling(config(), registrations.map(feature => feature.key === "C" ? { ...feature, endpoints: [] } : feature))).toThrow(/metered operation endpoint/);
  });
  it("allows disabled billing for a new product, but refuses an empty enabled catalog", () => {
    const source = { ...config(), subscriptions: {} };
    expect(() => compileProductBilling(source, registrations)).toThrow(/purchasable catalog/);
    expect(compileProductBilling({ ...source, enabled: false }, registrations).billing.enabled).toBe(false);
  });
});
