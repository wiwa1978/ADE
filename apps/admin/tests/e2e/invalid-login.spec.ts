import { expect, test } from "@playwright/test";

test("keeps invalid credentials user-facing without a console error", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });

  await page.goto("/nl/login");
  await page.locator('input[type="email"]').fill("missing-admin@example.invalid");
  await page.locator('input[type="password"]').fill("definitely-wrong-password");
  const responsePromise = page.waitForResponse((response) => response.url().includes("/sign-in/email"));
  await page.locator('form button[type="submit"]').first().click();
  const response = await responsePromise;

  expect(response.status()).toBe(401);
  await expect(page.getByText("Ongeldig e-mailadres of wachtwoord.")).toBeVisible();
  await expect(page.getByText("[INVALID_CREDENTIALS]", { exact: false })).toHaveCount(0);
  expect(consoleErrors.filter((message) => message.includes("[auth-client] Request failed"))).toEqual([]);
});
