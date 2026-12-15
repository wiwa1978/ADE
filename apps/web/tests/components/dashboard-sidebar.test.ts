import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/layout/backend/shared/backend-sidebar", () => ({ BackendSidebar: () => null }));
vi.mock("@/components/layout/backend/shared/backend-topbar", () => ({ BackendTopbar: () => null }));

import { DashboardSidebar } from "../../src/components/layout/backend/shared/dashboard-sidebar";

function classNames(element: { props: { className?: string } }) {
  return String(element.props.className ?? "").split(/\s+/);
}

describe("DashboardSidebar", () => {
  it("uses document scrolling instead of a nested viewport scroller", () => {
    const host = DashboardSidebar({ children: "content" }) as ReactElement<{ children: ReactElement<{ children: ReactNode[] }> }>;
    const shell = host.props.children;
    const inset = shell.props.children[1] as ReactElement<{ children: ReactNode[]; className?: string }>;
    const content = inset.props.children[1] as ReactElement<{ className?: string }>;

    expect(classNames(inset)).not.toContain("h-screen");
    expect(classNames(content)).not.toContain("overflow-y-auto");
    expect(classNames(content)).not.toContain("flex-1");
  });
});
