import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../src/messages/en.json";
import nl from "../../src/messages/nl.json";
import fr from "../../src/messages/fr.json";
import { ErrorCodeReference } from "../../src/components/layout/backend/admin/logs/error-code-reference";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children),
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("admin support reference", () => {
  it.each([["en", en], ["nl", nl], ["fr", fr]] as const)("renders translated headings and lookup guidance in %s", async (locale, messages) => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(NextIntlClientProvider, { locale, messages, children: createElement(ErrorCodeReference) }));
    });
    const content = JSON.stringify(renderer.toJSON());
    expect(content).toContain(messages.admin.errorCodes.code);
    expect(content).toContain("NETWORK_ERROR");
    expect(content).toContain("/admin/logs?errorCode=NETWORK_ERROR");
    expect(messages.admin.nav.errorCodes).toBeTruthy();
    await act(async () => renderer.unmount());
  });
  it("finds a canonical category from a pasted native auth alias", async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(NextIntlClientProvider, { locale: "en", messages: en, children: createElement(ErrorCodeReference) }));
    });
    await act(async () => renderer.root.findByType("input").props.onChange({ target: { value: "[INVALID_EMAIL_OR_PASSWORD]" } }));
    expect(renderer.root.findAllByType("a").map((link) => link.props.href))
      .toEqual(["/admin/logs?errorCode=INVALID_CREDENTIALS"]);
    await act(async () => renderer.unmount());
  });
});
