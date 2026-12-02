import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Container } from "../../src/components/ui/container";

describe("Container", () => {
  it("uses the overview width for wide admin pages", () => {
    const html = renderToStaticMarkup(createElement(Container, { size: "wide", children: "Admin content" }));

    expect(html).toContain("max-w-[100rem]");
    expect(html).toContain("2xl:max-w-[112rem]");
    expect(html).not.toContain("max-w-7xl");
  });

  it("keeps the standard width by default", () => {
    const html = renderToStaticMarkup(createElement(Container, { children: "Standard content" }));
    expect(html).toContain("max-w-7xl");
  });
});
