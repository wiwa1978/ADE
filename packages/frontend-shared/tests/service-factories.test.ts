import { describe, expect, it } from "vitest";

import { fixtureRequest } from "./support/api-payloads";

import * as frontendShared from "../src";
import { createCreditsApi } from "../src/credits";
import { createMeApi } from "../src/me-api";
import { createNotificationsApi } from "../src/notifications";

describe("service factories", () => {
  it("creates credits helpers using the injected request function", async () => {
    const request = fixtureRequest();
    const credits = createCreditsApi(request);

    await credits.getBalance();
    await credits.getHistory(25);
    await credits.getPurchases(10);
    await credits.downloadInvoice("pay_123");

    expect(request.mock.calls).toEqual([
      ["/me/credits/balance"],
      ["/me/credits/history?limit=25"],
      ["/me/credits/purchases?limit=10"],
      ["/me/credits/invoice", { method: "POST", body: JSON.stringify({ paymentId: "pay_123" }) }],
    ]);
  });

  it("encodes credits limit query values", async () => {
    const request = fixtureRequest();
    const credits = createCreditsApi(request);

    await credits.getHistory("10 & 20" as unknown as number);
    await credits.getPurchases("10 & 20" as unknown as number);

    expect(request.mock.calls).toEqual([
      ["/me/credits/history?limit=10%20%26%2020"],
      ["/me/credits/purchases?limit=10%20%26%2020"],
    ]);
  });

  it("creates notification helpers using the injected request function", async () => {
    const request = fixtureRequest();
    const notifications = createNotificationsApi(request);

    await notifications.list(15);
    await notifications.getUnreadCount();
    await notifications.getActiveBanner();
    await notifications.markAsRead("notif_123");
    await notifications.markAllAsRead();
    await notifications.delete("notif_123");

    expect(request.mock.calls).toEqual([
      ["/me/notifications?limit=15"],
      ["/me/notifications/unread-count"],
      ["/me/notifications/active-banner"],
      ["/me/notifications/notif_123/read", { method: "POST" }],
      ["/me/notifications/read-all", { method: "POST" }],
      ["/me/notifications/notif_123", { method: "DELETE" }],
    ]);
  });

  it("creates me helpers using the injected request function", async () => {
    const request = fixtureRequest();
    const me = createMeApi(request);
    const address = {
      street: "Main",
      number: "1",
      zipcode: "1000",
      town: "Brussels",
      countryId: "country-1",
    };

    await me.getSession();
    await me.getApplicationConfig();
    await me.getProfileAddress();
    await me.getSubscription();
    await me.getSubscriptionPayments(12);
    await me.downloadSubscriptionInvoice("pay_sub_123");
    await me.redeemVoucher("WELCOME");
    await expect(me.getCountries("nl")).resolves.toEqual([
      { id: "country-1", name: "Belgium", code: "BE", language: "nl" },
    ]);
    await me.createCheckoutSession("starter");
    await me.createCheckoutSession("starter", "SAVE10", address);
    await me.createSubscriptionCheckoutSession("pro");
    await me.createSubscriptionCheckoutSession("pro", "SAVE10", address);
    await me.createCustomerPortalSession();

    expect(request.mock.calls).toEqual([
      ["/me/session"],
      ["/me/application-config"],
      ["/me/profile-address"],
      ["/me/subscription"],
      ["/me/subscription/payments?limit=12"],
      ["/me/subscription/invoice", { method: "POST", body: JSON.stringify({ paymentId: "pay_sub_123" }) }],
      ["/me/vouchers/redeem", { method: "POST", body: JSON.stringify({ code: "WELCOME" }) }],
      ["/countries?lang=nl"],
      ["/payments/checkout", { method: "POST", body: JSON.stringify({ packageKey: "starter" }) }],
      ["/payments/checkout", {
        method: "POST",
        body: JSON.stringify({ packageKey: "starter", discountCode: "SAVE10", address }),
      }],
      ["/payments/checkout", { method: "POST", body: JSON.stringify({ billingMode: "subscriptions", planKey: "pro" }) }],
      ["/payments/checkout", {
        method: "POST",
        body: JSON.stringify({ billingMode: "subscriptions", planKey: "pro", discountCode: "SAVE10", address }),
      }],
      ["/me/customer-portal", { method: "POST" }],
    ]);
  });

  it("keeps the client query provider out of the root barrel", () => {
    expect("SharedQueryProvider" in frontendShared).toBe(false);
    expect("createDefaultQueryClient" in frontendShared).toBe(false);
  });
});
