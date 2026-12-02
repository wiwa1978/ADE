"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "../toast";
import { useTheme } from "../theme";
import { COLOR_THEMES, getThemeName, getThemeVariables } from "../themes";
import type { SettingsUi } from "./deps";

export function createAppearanceCard(deps: {
  ui: Pick<SettingsUi, "Card" | "CardHeader" | "CardTitle" | "CardDescription" | "CardContent">;
}) {
  const { Card, CardHeader, CardTitle, CardDescription, CardContent } = deps.ui;

  return function AppearanceCard() {
    const t = useTranslations("settings.appearance");
    const modes = useTranslations("theme");
    const { theme, setTheme, resolvedTheme, colorTheme, setColorTheme } = useTheme();
    const ModeIcon = resolvedTheme === "dark" ? Moon : Sun;

    function save(change: () => void) {
      try {
        change();
      } catch (error) {
        console.error("Could not save appearance preferences", error);
        toast.error(t("saveError"));
      }
    }

    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">{t("mode")}</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              {([
                ["light", Sun], ["dark", Moon], ["system", Monitor],
              ] as const).map(([mode, Icon]) => (
                <label key={mode} className="flex cursor-pointer items-center gap-3 rounded-lg border p-4 has-[:checked]:border-primary has-[:checked]:bg-accent">
                  <input type="radio" name="appearance-mode" value={mode}
                    checked={theme === mode} onChange={() => save(() => setTheme(mode))}
                    className="accent-primary" />
                  <Icon aria-hidden="true" className="h-4 w-4" />
                  <span className="text-sm font-medium">{modes(mode)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">{t("colorTheme")}</legend>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {t("themeCount", { count: COLOR_THEMES.length, mode: modes(resolvedTheme) })}
            </p>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {COLOR_THEMES.map((preset) => (
                <label key={preset} className="cursor-pointer space-y-3 rounded-xl border p-3 transition-colors hover:border-primary/50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring has-[:checked]:border-primary has-[:checked]:ring-1 has-[:checked]:ring-primary">
                  <span aria-hidden="true" style={getThemeVariables(preset, resolvedTheme)}
                    className="flex h-32 gap-4 overflow-hidden rounded-md border border-border bg-background p-3 text-foreground">
                    <span className="w-1/4 space-y-2 rounded bg-sidebar p-2">
                      <span className="block h-2 rounded bg-primary" />
                      <span className="block h-1 rounded bg-muted-foreground/60" />
                      <span className="block h-1 rounded bg-muted-foreground/60" />
                    </span>
                    <span className="flex-1 space-y-3 py-2">
                      <span className="block h-2 w-2/3 rounded bg-foreground" />
                      <span className="block h-1.5 rounded bg-muted-foreground/60" />
                      <span className="block h-1.5 rounded bg-muted-foreground/60" />
                      <span className="block h-3 w-1/3 rounded bg-primary" />
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <input type="radio" name="appearance-palette" value={preset}
                      checked={colorTheme === preset} onChange={() => save(() => setColorTheme(preset))}
                      aria-label={getThemeName(preset, resolvedTheme)}
                      className="sr-only" />
                    <ModeIcon aria-hidden="true" className="h-4 w-4 shrink-0" />
                    <span className="text-sm font-semibold">{getThemeName(preset, resolvedTheme)}</span>
                    {colorTheme === preset && <Check aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 text-primary" />}
                  </span>
                  <span className="block text-sm text-muted-foreground">{t(`themes.${preset}`)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-sm text-muted-foreground">{t("savedLocally")}</p>
        </CardContent>
      </Card>
    );
  };
}
