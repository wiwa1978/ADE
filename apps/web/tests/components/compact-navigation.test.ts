import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { useIsCompactNavigation } from "../../src/hooks/use-compact-navigation";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalWindow: PropertyDescriptor | undefined;
let consoleError: MockInstance;

beforeEach(() => {
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const original = console.error;
  consoleError = vi.spyOn(console, "error").mockImplementation((message, ...args) => {
    if (message === "react-test-renderer is deprecated. See https://react.dev/warnings/react-test-renderer") return;
    original(message, ...args);
  });
});

afterEach(() => {
  consoleError.mockRestore();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

describe("compact dashboard navigation", () => {
  it("uses the navigation drawer throughout tablet-sized viewports", async () => {
    let resize: (() => void) | undefined;
    const browser = {
      innerWidth: 1366,
      matchMedia: vi.fn(() => ({
        addEventListener: (_event: string, listener: () => void) => { resize = listener; },
        removeEventListener: vi.fn(),
      })),
    };
    Object.defineProperty(globalThis, "window", { configurable: true, value: browser });

    let compact = false;
    function Probe() {
      compact = useIsCompactNavigation();
      return null;
    }

    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(createElement(Probe)); });
    expect(compact).toBe(true);
    expect(browser.matchMedia).toHaveBeenCalledWith("(max-width: 1535px)");

    browser.innerWidth = 1536;
    await act(async () => { resize?.(); });
    expect(compact).toBe(false);

    act(() => renderer.unmount());
  });
});
