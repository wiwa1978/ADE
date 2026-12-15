"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useTheme } from "@/components/providers/theme-provider";
import { setCaptainEndpoint } from "./src/api";
import AdeApp from "./src/App";
import "./src/ade.css";

type AdeWorkspaceClientProps = {
  apiBaseUrl: string;
};

const ADE_THEME_TOKENS = [
  ["--background", "--background"],
  ["--foreground", "--foreground"],
  ["--surface", "--card"],
  ["--surface-raised", "--popover"],
  ["--field", "--input"],
  ["--nav", "--sidebar"],
  ["--muted", "--muted-foreground"],
  ["--border", "--border"],
  ["--primary", "--primary"],
  ["--primary-foreground", "--primary-foreground"],
  ["--primary-strong", "--primary"],
  ["--rose", "--destructive"],
  ["--shadow", "--shadow-color"],
] as const;

function asRgbChannels(context: CanvasRenderingContext2D, color: string) {
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = "rgb(1 2 3)";
  const sentinel = context.fillStyle;
  context.fillStyle = color;
  if (context.fillStyle === sentinel) return null;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return `${red} ${green} ${blue}`;
}

function AdeThemeScope({ children }: { children: ReactNode }) {
  const scopeRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const scope = scopeRef.current;
    if (!context || !scope) return;

    const synchronizeTheme = () => {
      const appTokens = getComputedStyle(root);
      for (const [adeToken, appToken] of ADE_THEME_TOKENS) {
        const color = appTokens.getPropertyValue(appToken).trim();
        const channels = color ? asRgbChannels(context, color) : null;
        if (channels) scope.style.setProperty(adeToken, channels);
      }
    };

    synchronizeTheme();
    const observer = new MutationObserver(synchronizeTheme);
    observer.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
    return () => observer.disconnect();
  }, []);

  return <div ref={scopeRef} className="ade-theme-scope h-full w-full" data-accent="on">{children}</div>;
}

export function AdeWorkspaceClient({ apiBaseUrl }: AdeWorkspaceClientProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const hostTheme = resolvedTheme === "light" ? "light" : "dark";

  useLayoutEffect(() => {
    const baseUrl = `${apiBaseUrl.replace(/\/+$/, "")}/api/ade`;
    setCaptainEndpoint({
      flavor: "remote",
      baseUrl,
      region: "eu",
    });
  }, [apiBaseUrl]);

  return (
    <div className="h-[calc(100vh-4rem)] w-full overflow-hidden">
      <AdeThemeScope>
        <AdeApp hostTheme={hostTheme} onThemeChange={setTheme} />
      </AdeThemeScope>
    </div>
  );
}
