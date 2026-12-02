import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getApplicationConfig: vi.fn(),
  requireAuth: vi.fn(),
  render: vi.fn(),
}));

vi.mock("@/lib/auth-session", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/api/me.server", () => ({ getMyApplicationConfigServer: mocks.getApplicationConfig }));
vi.mock("@/composition/product-routes", () => ({
  productRouteContributions: [{
    id: "test-products",
    routes: [
      { id: "free-route", path: "/extensions/notes/providers", render: mocks.render },
      { id: "paid-route", path: "/extensions/notes/maps", requiredCapability: "notes.heatmap", render: mocks.render },
    ],
  }],
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(() => { throw new Error("not found"); }) }));

import ProductRoutePage from "../src/app/[locale]/(backend)/extensions/[...productRoute]/page";

describe("product extension authentication", () => {
  beforeEach(() => {
    mocks.getApplicationConfig.mockReset();
    mocks.getApplicationConfig.mockResolvedValue({ capabilities: [] });
    mocks.requireAuth.mockReset();
    mocks.render.mockReset();
  });

  it("validates the session and capabilities before rendering a route", async () => {
    const order: string[] = [];
    mocks.requireAuth.mockImplementation(async () => { order.push("auth"); return { user: { id: "user-1" } }; });
    mocks.getApplicationConfig.mockImplementation(async () => { order.push("capabilities"); return { capabilities: [] }; });
    mocks.render.mockImplementation(async () => { order.push("render"); return null; });

    await ProductRoutePage({
      params: Promise.resolve({ productRoute: ["notes", "providers"] }),
      searchParams: Promise.resolve({}),
    });

    expect(order).toEqual(["auth", "capabilities", "render"]);
  });

  it("does not render a route when its capability is not granted", async () => {
    await expect(ProductRoutePage({
      params: Promise.resolve({ productRoute: ["notes", "maps"] }),
      searchParams: Promise.resolve({}),
    })).rejects.toThrow("not found");

    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("renders a paid route when its capability is granted", async () => {
    mocks.getApplicationConfig.mockResolvedValue({ capabilities: ["notes.heatmap"] });

    await ProductRoutePage({
      params: Promise.resolve({ productRoute: ["notes", "maps"] }),
      searchParams: Promise.resolve({}),
    });

    expect(mocks.render).toHaveBeenCalledOnce();
  });
});
