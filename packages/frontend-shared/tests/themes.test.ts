import { describe, expect, it } from "vitest";
import { COLOR_THEMES, getThemeName, getThemeVariables, isColorTheme } from "../src/themes";

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrast(first: string, second: string) {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

describe("theme palettes", () => {
  it("offers 19 distinct families with different light and dark palettes", () => {
    expect(COLOR_THEMES).toHaveLength(19);
    expect(new Set(COLOR_THEMES).size).toBe(19);
    for (const mode of ["light", "dark"] as const) {
      const signatures = COLOR_THEMES.map((theme) => {
        expect(isColorTheme(theme)).toBe(true);
        expect(getThemeName(theme, mode).trim()).not.toBe("");
        const colors = getThemeVariables(theme, mode);
        return [colors["--background"], colors["--primary"]].join(":");
      });
      expect(new Set(signatures).size).toBe(COLOR_THEMES.length);
    }
    for (const theme of COLOR_THEMES) {
      expect(getThemeVariables(theme, "light")).not.toEqual(getThemeVariables(theme, "dark"));
    }
  });

  it("uses the familiar names for paired variants", () => {
    expect(getThemeName("catppuccin", "light")).toBe("Catppuccin Latte");
    expect(getThemeName("catppuccin", "dark")).toBe("Catppuccin Mocha");
    expect(getThemeName("tokyo", "light")).toBe("Tokyo Day");
    expect(getThemeName("tokyo", "dark")).toBe("Tokyo Night");
    expect(getThemeName("rose-pine", "light")).toBe("Rosé Pine Dawn");
    expect(getThemeName("one", "dark")).toBe("One Dark");
    expect(getThemeName("dawn", "dark")).toBe("Dawn");
  });

  it.each(COLOR_THEMES.flatMap((theme) => (["light", "dark"] as const).map((mode) => ({ theme, mode }))))(
    "$theme / $mode provides readable text and complete semantic colors",
    ({ theme, mode }) => {
      const variables = getThemeVariables(theme, mode);
      const pairs = [
        ["--background", "--foreground"], ["--card", "--card-foreground"],
        ["--popover", "--popover-foreground"], ["--primary", "--primary-foreground"],
        ["--secondary", "--secondary-foreground"], ["--muted", "--muted-foreground"],
        ["--accent", "--accent-foreground"], ["--destructive", "--destructive-foreground"],
        ["--sidebar", "--sidebar-foreground"], ["--sidebar-primary", "--sidebar-primary-foreground"],
        ["--sidebar-accent", "--sidebar-accent-foreground"],
      ] as const;
      for (const [background, foreground] of pairs) {
        expect(contrast(variables[background]!, variables[foreground]!), `${background} / ${foreground}`)
          .toBeGreaterThanOrEqual(4.5);
      }
      expect(new Set([1, 2, 3, 4, 5].map((index) => variables[`--chart-${index}`])).size).toBe(5);
      expect(Object.values(variables).every((value) => /^#[0-9a-f]{6}$/.test(value))).toBe(true);
    },
  );
});
