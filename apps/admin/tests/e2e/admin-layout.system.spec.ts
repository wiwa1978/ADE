import { expect, test } from "@playwright/test";
import { systemApiSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";

if (process.env.E2E_SYSTEM !== "1" || !email || !password) {
  throw new Error("Run this suite through the test:e2e:admin:system script");
}

test.use({ viewport: { width: 1920, height: 1080 } });

test("admin pages use the overview content width", async ({ page }) => {
  const missingMessages: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("MISSING_MESSAGE")) missingMessages.push(message.text());
  });
  const signIn = await systemApiSignIn(page, `${apiURL}/admin-auth/sign-in/email`, { email, password });
  const responseBody = await signIn.text();
  expect(signIn.status(), responseBody).toBe(200);

  await page.goto("/en/admin/overview");
  await expect(page).toHaveURL(/\/en\/admin\/overview(?:[/?#]|$)/);

  async function contentWidth(path: string) {
    await page.goto(path);
    const container = page.locator('main > [data-slot="container"]').first();
    await expect(container).toBeVisible();
    return container.evaluate((element) => element.getBoundingClientRect().width);
  }

  const overviewWidth = await contentWidth("/en/admin/overview");
  expect(overviewWidth).toBeGreaterThan(1_280);

  for (const path of ["/en/admin/users", "/en/admin/operations", "/en/admin/billing", "/en/admin/system"]) {
    expect(await contentWidth(path)).toBe(overviewWidth);
  }

  expect(missingMessages).toEqual([]);
});
