import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import BreadcrumbPageClient from "../../src/components/layout/backend/shared/breadcrumb-pageclient";
import en from "../../src/messages/en.json";
import nl from "../../src/messages/nl.json";
import fr from "../../src/messages/fr.json";

const navigation = vi.hoisted(() => ({ pathname: "/en/admin/error-codes" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

describe("admin breadcrumbs", () => {
  it.each([["en", en], ["nl", nl], ["fr", fr]] as const)("translates error-code breadcrumbs without missing messages in %s", (locale, messages) => {
    navigation.pathname = `/${locale}/admin/error-codes`;
    const onError = vi.fn();
    const html = renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale, messages, timeZone: "UTC", onError, children: createElement(BreadcrumbPageClient),
    }));
    expect(html).toContain(messages.breadcrumb["error-codes"].replace(/'/g, "&#x27;"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("formats unknown route segments without requesting a missing translation", () => {
    navigation.pathname = "/en/admin/extensions/custom-report";
    const onError = vi.fn();
    const html = renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: "en", messages: en, timeZone: "UTC", onError, children: createElement(BreadcrumbPageClient),
    }));
    expect(html).toContain("Custom Report");
    expect(html).not.toContain("Extensions");
    expect(onError).not.toHaveBeenCalled();
  });
});
