import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePathname } from "next/navigation";
import { COLOR_THEMES } from "@platform/frontend-shared/themes";
import { AppearanceCard } from "@/components/layout/backend/settings";
import { TabsContent, TabsTrigger } from "@/components/ui/tabs";
import SettingsPage from "../../src/app/[locale]/(backend)/settings/page";
import AppearancePage from "../../src/app/[locale]/(backend)/settings/appearance/page";
import AdminSettingsPage from "../../../admin/src/app/[locale]/(backend)/settings/page";
import AdminAppearancePage from "../../../admin/src/app/[locale]/(backend)/settings/appearance/page";
import en from "../../src/messages/en.json";
import nl from "../../src/messages/nl.json";
import fr from "../../src/messages/fr.json";
import adminEn from "../../../admin/src/messages/en.json";
import adminNl from "../../../admin/src/messages/nl.json";
import adminFr from "../../../admin/src/messages/fr.json";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/layout/backend/settings", () => ({
  ProfileCard: vi.fn(), DateTimeCard: vi.fn(), AppearanceCard: vi.fn(),
  EmailChangeCard: vi.fn(), ChangePasswordCard: vi.fn(), TwoFactorCard: vi.fn(),
  PasskeysCard: vi.fn(), ActiveSessionsCard: vi.fn(), LinkedAccountsCard: vi.fn(),
  DeleteAccountCard: vi.fn(), DataExportCard: vi.fn(), ApiKeysCard: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

describe.each([
  { name: "customer", Page: SettingsPage, AppearanceRoute: AppearancePage },
  { name: "admin", Page: AdminSettingsPage, AppearanceRoute: AdminAppearancePage },
])("$name appearance settings navigation", ({ Page, AppearanceRoute }) => {
  it("serves the same tabbed settings at the appearance route", () => {
    expect(AppearanceRoute).toBe(Page);
  });

  it.each(["en", "nl", "fr"])("supports the %s localized appearance URL and accessible tab", (locale) => {
    vi.mocked(usePathname).mockReturnValue(`/${locale}/settings/appearance`);
    const replaceState = vi.fn();
    vi.stubGlobal("window", { history: { replaceState } });
    const tabs = Page().props.children[1];
    expect(tabs.props.defaultValue).toBe("appearance");
    const triggers = tabs.props.children[0].props.children;
    const appearanceTrigger = triggers.find((child: ReactElement<{ value?: string }>) =>
      child.type === TabsTrigger && child.props.value === "appearance");
    expect(appearanceTrigger.props["aria-label"]).toBe("tabs.appearance");
    const appearancePanel = tabs.props.children.find((child: ReactElement<{ value?: string }>) =>
      child.type === TabsContent && child.props.value === "appearance");
    expect(appearancePanel.props.children.type).toBe(AppearanceCard);
    tabs.props.onValueChange("security");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", `/${locale}/settings`);
    tabs.props.onValueChange("appearance");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", `/${locale}/settings/appearance`);
  });

  it("keeps profile as the existing settings entry point", () => {
    vi.mocked(usePathname).mockReturnValue("/en/settings");
    expect(Page().props.children[1].props.defaultValue).toBe("profile");
  });

  it.each([en, nl, fr, adminEn, adminNl, adminFr])("provides all appearance translations", (messages) => {
    expect(messages.settings.tabs.appearance).toBeTruthy();
    expect(messages.breadcrumb.appearance).toBe(messages.settings.tabs.appearance);
    expect(messages.breadcrumb.settings).toBeTruthy();
    expect(Object.keys(messages.settings.appearance).sort()).toEqual(
      ["title", "description", "mode", "colorTheme", "themeCount", "themes", "savedLocally", "saveError"].sort(),
    );
    expect(Object.values(messages.settings.appearance).every(Boolean)).toBe(true);
    expect(Object.keys(messages.settings.appearance.themes).sort()).toEqual([...COLOR_THEMES].sort());
    expect(Object.values(messages.settings.appearance.themes).every((text) => text.trim().length > 0)).toBe(true);
    expect(messages.settings.appearance.themeCount).toContain("{count}");
    expect(messages.settings.appearance.themeCount).toContain("{mode}");
  });
});
