import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

// Each case re-imports the API module graph after `vi.resetModules()`; that costs seconds when the
// four app suites run concurrently, which is load, not a stalled test.
vi.setConfig({ testTimeout: 30_000 });

/**
 * The feature extension point is only worth having if a disabled flag actually removes the
 * surface. These tests load the guard against a mocked product definition, which is the single
 * place a product turns a platform feature off.
 */
async function gatedRouter(features: Record<string, boolean> | undefined) {
  vi.resetModules();
  vi.doMock("../../src/composition/product-definition", () => ({
    productDefinition: {
      id: "test-product",
      displayName: "Test product",
      billing: { enabled: true, mode: "subscriptions" },
      ...(features ? { features } : {}),
      capabilities: [],
    },
  }));

  const { featureGate } = await import("../../src/lib/feature-guards");
  const router = new Hono();
  router.use("/vouchers/*", featureGate("vouchers"));
  router.post("/vouchers/redeem", (c) => c.json({ success: true }));

  return router;
}

afterEach(() => {
  vi.doUnmock("../../src/composition/product-definition");
  vi.resetModules();
});

describe("platform feature gate", () => {
  it("serves the surface when the product leaves the flag unset", async () => {
    const router = await gatedRouter(undefined);

    const res = await router.request("/vouchers/redeem", { method: "POST" });

    expect(res.status).toBe(200);
  });

  it("serves the surface when the product enables the flag explicitly", async () => {
    const router = await gatedRouter({ vouchers: true });

    const res = await router.request("/vouchers/redeem", { method: "POST" });

    expect(res.status).toBe(200);
  });

  it("answers a disabled surface as absent rather than forbidden", async () => {
    const router = await gatedRouter({ vouchers: false });

    const res = await router.request("/vouchers/redeem", { method: "POST" });

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ success: false, error: { message: "Not found" } });
  });

  it("leaves unrelated features enabled when one is switched off", async () => {
    vi.resetModules();
    vi.doMock("../../src/composition/product-definition", () => ({
      productDefinition: {
        id: "test-product",
        displayName: "Test product",
        billing: { enabled: true, mode: "subscriptions" },
        features: { vouchers: false },
        capabilities: [],
      },
    }));

    const { applicationConfig } = await import("../../src/config/application");

    expect(applicationConfig.features).toMatchObject({
      billing: true,
      notifications: true,
      discounts: true,
      vouchers: false,
    });
  });

  // The admin half must honour the same flags: a product that switches vouchers or notifications
  // off must not still expose their admin CRUD.
  it("removes the admin surfaces of a disabled feature", async () => {
    vi.resetModules();
    vi.doMock("../../src/composition/product-definition", () => ({
      productDefinition: {
        id: "test-product",
        displayName: "Test product",
        billing: { enabled: true, mode: "subscriptions" },
        features: { vouchers: false, notifications: false, discounts: false },
        capabilities: [],
      },
    }));
    vi.doMock("../../src/env", () => ({
      env: { NODE_ENV: "test", APP_URL: "http://localhost" },
    }));

    const { createAdminRouter } = await import("../../src/routes/admin");
    const router = createAdminRouter({
      authModule: { requireAuth: (_c: unknown, next: () => Promise<void>) => next() },
    } as never);

    const [vouchers, voucherDetail, notifications, sendAll, discounts] = await Promise.all([
      router.request("/vouchers"),
      router.request("/vouchers/88888888-8888-4888-8888-888888888888"),
      router.request("/notifications"),
      router.request("/notifications/send-all", { method: "POST" }),
      router.request("/discounts"),
    ]);

    expect([vouchers.status, voucherDetail.status, notifications.status, sendAll.status, discounts.status])
      .toEqual([404, 404, 404, 404, 404]);
  });
});
