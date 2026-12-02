import { createElement, type HTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider, useTheme } from "@platform/frontend-shared/theme";
import { COLOR_THEMES, getThemeName, getThemeVariables, isColorTheme, isThemeMode } from "@platform/frontend-shared/themes";
import { createAppearanceCard } from "../../../../packages/frontend-shared/src/settings/appearance-card";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let current: ReturnType<typeof useTheme> | undefined;
let renderer: ReactTestRenderer | undefined;
let systemDark = false;
const stored = new Map<string, string>();
const classes = new Set<string>();
const variables = new Map<string, string>();
const root = {
  classList: {
    remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
    add: (name: string) => classes.add(name),
  },
  dataset: { theme: "" },
  style: {
    colorScheme: "",
    setProperty: (name: string, value: string) => variables.set(name, value),
  },
};
class SystemQuery extends EventTarget {
  get matches() { return systemDark; }
}
let media: SystemQuery;
let browser: EventTarget;

function context() {
  if (!current) throw new Error("Theme context is not mounted");
  return current;
}

function Probe() {
  current = useTheme();
  return createElement("span", null, `${current.colorTheme}:${current.theme}:${current.resolvedTheme}`);
}

function Primitive(props: HTMLAttributes<HTMLDivElement>) {
  return createElement("div", props);
}
const AppearanceCard = createAppearanceCard({
  ui: {
    Card: Primitive, CardHeader: Primitive, CardTitle: Primitive,
    CardDescription: Primitive, CardContent: Primitive,
  },
});

async function mount(withCard = false) {
  await act(async () => {
    renderer = create(createElement(ThemeProvider, {
      children: [createElement(Probe, { key: "probe" }),
        withCard ? createElement(AppearanceCard, { key: "card" }) : null],
    }));
  });
}

beforeEach(() => {
  stored.clear();
  classes.clear();
  variables.clear();
  systemDark = false;
  current = undefined;
  toastError.mockClear();
  media = new SystemQuery();
  browser = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
    },
    matchMedia: () => media,
  });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", { documentElement: root });
  const originalError = console.error;
  vi.spyOn(console, "error").mockImplementation((message, ...args) => {
    if (typeof message === "string" && message.startsWith("react-test-renderer is deprecated")) return;
    originalError(message, ...args);
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("appearance preferences", () => {
  it("renders server defaults without accessing browser APIs", () => {
    vi.stubGlobal("window", undefined);
    expect(renderToStaticMarkup(createElement(ThemeProvider, {
      children: createElement(Probe),
    }))).toContain("anthropic:system:light");
  });

  it("server-renders the complete appearance gallery without falling back to client rendering", () => {
    vi.stubGlobal("window", undefined);
    const markup = renderToStaticMarkup(createElement(ThemeProvider, {
      children: createElement(AppearanceCard),
    }));
    for (const preset of COLOR_THEMES) {
      expect(markup).toContain(`aria-label="${getThemeName(preset, "light")}"`);
      expect(markup).toContain(`value="${preset}"`);
    }
    expect(markup.match(/name="appearance-palette"/g)).toHaveLength(COLOR_THEMES.length);
  });

  it.each(COLOR_THEMES.flatMap((theme) => (["light", "dark"] as const).map((mode) => ({ theme, mode }))))(
    "applies the complete $theme / $mode palette",
    async ({ theme, mode }) => {
      stored.set("theme", mode);
      stored.set("theme-palette", theme);
      await mount();
      expect(context()).toMatchObject({ theme: mode, colorTheme: theme, resolvedTheme: mode });
      expect(root.dataset.theme).toBe(theme);
      expect(classes).toEqual(new Set([mode]));
      expect(root.style.colorScheme).toBe(mode);
      expect(Object.fromEntries(variables)).toEqual(getThemeVariables(theme, mode));
      expect(variables.size).toBe(32);
    },
  );

  it("preserves existing mode preferences and persists palette and mode independently across remounts", async () => {
    stored.set("theme", "dark");
    await mount();
    expect(context().colorTheme).toBe("anthropic");
    await act(async () => context().setColorTheme("monokai"));
    expect(context()).toMatchObject({ theme: "dark", colorTheme: "monokai" });
    await act(async () => context().setTheme("light"));
    expect(context().colorTheme).toBe("monokai");
    expect(stored.get("theme")).toBe("light");
    expect(stored.get("theme-palette")).toBe("monokai");
    await act(async () => renderer?.unmount());
    await mount();
    expect(context()).toMatchObject({ theme: "light", colorTheme: "monokai" });
  });

  it("follows system changes without resetting the palette, but respects an explicit mode", async () => {
    stored.set("theme-palette", "tokyo");
    await mount();
    await act(async () => {
      systemDark = true;
      media.dispatchEvent(new Event("change"));
    });
    expect(context()).toMatchObject({ resolvedTheme: "dark", colorTheme: "tokyo" });
    expect(variables.get("--background")).toBe(getThemeVariables("tokyo", "dark")["--background"]);
    await act(async () => context().setTheme("light"));
    await act(async () => { media.dispatchEvent(new Event("change")); });
    expect(context().resolvedTheme).toBe("light");
  });

  it("updates open tabs when storage changes and rejects unknown stored values", async () => {
    stored.set("theme", "invalid");
    stored.set("theme-palette", "invalid");
    await mount();
    expect(context()).toMatchObject({ theme: "system", colorTheme: "anthropic" });
    await act(async () => {
      stored.set("theme", "dark");
      stored.set("theme-palette", "github");
      browser.dispatchEvent(new Event("storage"));
    });
    expect(context()).toMatchObject({ theme: "dark", colorTheme: "github" });
    expect(isThemeMode("github")).toBe(false);
    expect(isColorTheme("dark")).toBe(false);
  });

  it("offers every palette and three modes, with previews and names matching the selected mode", async () => {
    await mount(true);
    const inputs = renderer!.root.findAllByType("input");
    expect(inputs.map((input) => input.props.value)).toEqual([
      "light", "dark", "system", ...COLOR_THEMES,
    ]);
    await act(async () => inputs.find((input) => input.props.value === "github")!.props.onChange());
    await act(async () => inputs.find((input) => input.props.value === "dark")!.props.onChange());
    expect(context()).toMatchObject({ colorTheme: "github", theme: "dark" });
    const previews = renderer!.root.findAll((node) => node.type === "span" && node.props.style);
    expect(previews.map((preview) => preview.props.style)).toEqual(
      COLOR_THEMES.map((theme) => getThemeVariables(theme, "dark")),
    );
    const palettes = renderer!.root.findAllByType("input")
      .filter((input) => input.props.name === "appearance-palette");
    expect(palettes.map((input) => input.props["aria-label"])).toEqual(
      COLOR_THEMES.map((theme) => getThemeName(theme, "dark")),
    );
    const descriptions = renderer!.root.findAllByType("span")
      .flatMap((span) => span.children.filter((child) => typeof child === "string"))
      .filter((text) => text.startsWith("themes."));
    expect(descriptions).toEqual(COLOR_THEMES.map((theme) => `themes.${theme}`));
  });

  it.each(COLOR_THEMES)("selects and persists %s through its gallery card without changing mode", async (preset) => {
    stored.set("theme", "dark");
    await mount(true);
    await act(async () => renderer!.root.findAllByType("input")
      .find((input) => input.props.value === preset)!.props.onChange());
    expect(context()).toMatchObject({ colorTheme: preset, theme: "dark" });
    expect(stored.get("theme-palette")).toBe(preset);
    expect(renderer!.root.findAllByType("input")
      .filter((input) => input.props.name === "appearance-palette" && input.props.checked)
      .map((input) => input.props.value)).toEqual([preset]);
  });

  it("reports persistence failures without changing the selected palette", async () => {
    await mount(true);
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => renderer!.root.findAllByType("input")
      .find((input) => input.props.value === "tokyo")!.props.onChange());
    expect(toastError).toHaveBeenCalledWith("saveError [OPERATION_FAILED]");
    expect(context().colorTheme).toBe("anthropic");
  });
});
