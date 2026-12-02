import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { catalog } = vi.hoisted(() => ({ catalog: { packages: [{ key: "customPack", name: "My configured package", description: "New offer from the API", credits: 20, bonus: 4, price: 1234, currency: "USD", popular: false }], handlePurchase: vi.fn() } }));
vi.mock("@/app/[locale]/(backend)/billing/client-wrapper", () => ({ useBilling: () => catalog }));
vi.mock("next-intl", () => ({ useLocale: () => "en", useTranslations: () => Object.assign((key: string, values?: { count?: number }) => values?.count === undefined ? key : `${key}: ${values.count}`, { has: () => false }) }));
import { CreditPricing } from "../../src/components/layout/backend/billing/credit-pricing";

describe("server-configured credit offers", () => {
  it("renders new package keys, descriptions, bonus credits and configured currency without a frontend catalog edit", () => {
    const html = renderToStaticMarkup(createElement(CreditPricing, { showContainer: false }));
    expect(html).toContain("My configured package");
    expect(html).toContain("New offer from the API");
    expect(html).toContain("$12.34");
    expect(html).toContain("features.total: 24");
    expect(html).toContain("purchase");
    expect(html).not.toContain("€");
  });
});
