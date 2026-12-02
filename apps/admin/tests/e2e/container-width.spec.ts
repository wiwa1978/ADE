import { expect, test } from "@playwright/test";

import { containerSizeClassNames } from "../../src/components/ui/container";

test.use({ viewport: { width: 1920, height: 1080 } });

test("wide containers use more desktop width than standard containers", async ({ page }) => {
  const classNames = containerSizeClassNames;
  await page.goto("/en/login");
  await page.evaluate(({ default: standard, wide }) => {
    document.body.insertAdjacentHTML("beforeend", `<div class="test-standard ${standard}">Standard</div><div class="test-wide ${wide}">Wide</div>`);
  }, classNames);

  const standardWidth = await page.locator(".test-standard").evaluate((element) => element.getBoundingClientRect().width);
  const wideWidth = await page.locator(".test-wide").evaluate((element) => element.getBoundingClientRect().width);

  expect(standardWidth).toBe(1_280);
  expect(wideWidth).toBe(1_792);
});
