import { createElement, type AnchorHTMLAttributes } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  signInEmail: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ href, children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
    createElement("a", { href, ...props }, children),
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) => {
    const messages: Record<string, string> = {
      "auth.login.title": "Welcome back",
      "auth.login.subtitle": "Sign in to your account to continue",
      "auth.login.email": "Email",
      "auth.login.password": "Password",
      "auth.login.rememberMe": "Remember me",
      "auth.login.submit": "Sign in",
      "auth.login.submitting": "Signing in...",
      "auth.login.emailPlaceholder": "you@example.test",
      "auth.login.passwordPlaceholder": "Password",
    };
    return messages[`${namespace}.${key}`] ?? key;
  },
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signIn: { email: mocks.signInEmail, magicLink: vi.fn() },
    signOut: mocks.signOut,
    sendVerificationEmail: vi.fn(),
  },
}));

vi.mock("@/components/layout/frontend/social-auth-buttons", () => ({
  SocialAuthButtons: () => null,
}));

import LoginPage from "../../src/app/[locale]/(frontend)/(auth)/login/page";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("LoginPage", () => {
  let renderer: ReactTestRenderer | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.signInEmail.mockResolvedValue({
      data: { user: { role: "user" } },
      error: null,
    });
  });

  it("shows a localized progress screen while routing after successful password sign-in", async () => {
    await act(async () => {
      renderer = create(createElement(LoginPage));
    });

    const email = renderer!.root.findAllByType("input").find((input) => input.props.type === "email");
    const password = renderer!.root.findAllByType("input").find((input) => input.props.type === "password");
    expect(email).toBeDefined();
    expect(password).toBeDefined();

    await act(async () => {
      email!.props.onChange({ target: { name: email!.props.name, value: "user@example.test" }, type: "change" });
      password!.props.onChange({ target: { name: password!.props.name, value: "CorrectHorseBatteryStaple1" }, type: "change" });
    });

    const form = renderer!.root.findByType("form");
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn(), persist: vi.fn() });
    });

    expect(renderer!.root.findByProps({ role: "progressbar" }).props["aria-label"]).toBe("Signing in...");
    expect(renderer!.root.findAllByType("h1")[0].children).toContain("Welcome back");
    expect(mocks.push).toHaveBeenCalledWith("/dashboard");
  });
});
