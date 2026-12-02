import { vi } from "vitest";

// Payment regressions use synthetic offers; the starter catalog stays disabled.
vi.mock("../../src/composition/product-billing.json", async () => ({
  default: (await import("./billing-catalog.json")).default,
}));
