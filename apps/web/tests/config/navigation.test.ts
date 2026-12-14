import { describe, expect, it } from "vitest";

import { FrontendAuthItems, FrontendNavItems } from "../../src/config/frontend-navbar";
import { BackendNavItems, getBackendNavItems, getUserDropdownNavItems } from "../../src/config/backend-navbar-dashboard";

describe("web navigation config", () => {
  it("keeps unique frontend navigation urls", () => {
    const urls = FrontendNavItems.map((item) => item.url);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("contains expected auth entries", () => {
    expect(FrontendAuthItems.login.url).toBe("/login");
    expect(FrontendAuthItems.signup.url).toBe("/signup");
  });

  it("contains expected dashboard sidebar entries", () => {
    expect(BackendNavItems).toHaveLength(1);
    expect(BackendNavItems).toEqual([
      expect.objectContaining({
        title: "dashboard.nav.overview",
        url: "/dashboard",
      }),
    ]);
  });

  it("exposes ADE in the customer sidebar", () => {
    expect(getBackendNavItems({})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: "dashboard.nav.ade", url: "/ade" }),
      ]),
    );
  });

  it("hides billing navigation when no billing surfaces are enabled", () => {
    expect(getBackendNavItems({ billing: { creditSurfacesEnabled: false, subscriptionSurfacesEnabled: false } })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: "/dashboard" }),
        expect.objectContaining({ url: "/ade" }),
      ]),
    );
  });

  it.each(["creditSurfacesEnabled", "subscriptionSurfacesEnabled", "transactionSurfacesEnabled"])("keeps billing out of the sidebar when %s is enabled", (surface) => {
    expect(getBackendNavItems({ billing: { [surface]: true } })).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ url: "/billing" })]),
    );
  });

  it("keeps billing history available in the dropdown when sales are disabled", () => {
    expect(getUserDropdownNavItems({ billing: { creditSurfacesEnabled: false, subscriptionSurfacesEnabled: false } })).toEqual([
      expect.objectContaining({ url: "/settings" }),
      expect.objectContaining({ url: "/billing" }),
    ]);

    expect(getUserDropdownNavItems({ billing: { creditSurfacesEnabled: true, subscriptionSurfacesEnabled: false } })).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: "/billing" })]),
    );
    expect(getUserDropdownNavItems({ billing: { creditSurfacesEnabled: false, subscriptionSurfacesEnabled: false, transactionSurfacesEnabled: true } })).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: "/billing" })]),
    );
  });
});
