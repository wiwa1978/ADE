"use client";

import * as React from "react";
import {
  getThemeVariables, isColorTheme, isThemeMode,
  type ColorTheme, type ResolvedTheme, type ThemeMode,
} from "./themes";

type Theme = ThemeMode;

interface ThemeProviderProps {
  children: React.ReactNode;
  attribute?: "class" | `data-${string}` | string;
  defaultTheme?: Theme;
  enableSystem?: boolean;
  disableTransitionOnChange?: boolean;
  storageKey?: string;
}

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  colorTheme: ColorTheme;
  setColorTheme: (theme: ColorTheme) => void;
}

const ThemeContext = React.createContext<ThemeContextValue | undefined>(undefined);

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined") {
    return "light";
  }

  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function subscribeToPreferences(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener("appearance-change", onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener("appearance-change", onStoreChange);
  };
}

function useStoredPreference<T extends string>(
  storageKey: string, defaultValue: T, isValid: (value: unknown) => value is T,
) {
  const value = React.useSyncExternalStore(
    subscribeToPreferences,
    () => {
      const stored = window.localStorage.getItem(storageKey);
      return isValid(stored) ? stored : defaultValue;
    },
    () => defaultValue,
  );
  const setValue = React.useCallback((nextValue: T) => {
    window.localStorage.setItem(storageKey, nextValue);
    window.dispatchEvent(new Event("appearance-change"));
  }, [storageKey]);
  return [value, setValue] as const;
}

function subscribeToSystemTheme(onStoreChange: () => void) {
  if (typeof window === "undefined") {
    return () => {};
  }

  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  mediaQuery.addEventListener("change", onStoreChange);
  return () => {
    mediaQuery.removeEventListener("change", onStoreChange);
  };
}

function resolveTheme(theme: Theme, enableSystem: boolean, systemTheme: ResolvedTheme): ResolvedTheme {
  if (theme === "system" && enableSystem) {
    return systemTheme;
  }

  return theme === "dark" ? "dark" : "light";
}

function disableTransitionsTemporarily() {
  const style = document.createElement("style");
  style.appendChild(document.createTextNode("*{transition:none!important}"));
  document.head.appendChild(style);

  document.body.getBoundingClientRect();
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      style.remove();
    });
  });
}

export function ThemeProvider({
  children,
  attribute = "class",
  defaultTheme = "system",
  enableSystem = true,
  disableTransitionOnChange = false,
  storageKey = "theme",
}: ThemeProviderProps) {
  const [theme, setTheme] = useStoredPreference(storageKey, defaultTheme, isThemeMode);
  const [colorTheme, setColorTheme] = useStoredPreference(
    `${storageKey}-palette`, "anthropic", isColorTheme,
  );
  const systemTheme = React.useSyncExternalStore<ResolvedTheme>(
    subscribeToSystemTheme,
    getSystemTheme,
    (): ResolvedTheme => "light"
  );
  const resolvedTheme = React.useMemo(
    () => resolveTheme(theme, enableSystem, systemTheme),
    [enableSystem, systemTheme, theme]
  );

  React.useEffect(() => {
    const root = document.documentElement;

    if (disableTransitionOnChange) {
      disableTransitionsTemporarily();
    }

    if (attribute === "class") {
      root.classList.remove("light", "dark");
      root.classList.add(resolvedTheme);
    } else {
      root.setAttribute(attribute, resolvedTheme);
    }

    root.style.colorScheme = resolvedTheme;
    root.dataset.theme = colorTheme;
    for (const [name, value] of Object.entries(getThemeVariables(colorTheme, resolvedTheme))) {
      root.style.setProperty(name, value);
    }
  }, [attribute, colorTheme, disableTransitionOnChange, resolvedTheme]);

  const value = React.useMemo(
    () => ({ theme, resolvedTheme, setTheme, colorTheme, setColorTheme }),
    [resolvedTheme, setTheme, theme, colorTheme, setColorTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = React.useContext(ThemeContext);

  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }

  return context;
}
