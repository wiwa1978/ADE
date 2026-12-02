import { expect, test } from "@playwright/test";
import { submitSystemSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const userEmail = process.env.E2E_USER_EMAIL;
const userPassword = process.env.E2E_USER_PASSWORD;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";

if (process.env.E2E_SYSTEM !== "1" || !email || !password || !userEmail || !userPassword) {
  throw new Error("Run this suite through the test:e2e:admin:system script");
}

test("administrator can use every subscription billing section", async ({ page }) => {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(apiURL) && response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });

  await page.goto("/en/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await submitSystemSignIn(page);

  await expect(page).toHaveURL(/\/en\/admin\/overview(?:[/?#]|$)/);
  await expect(page.getByRole("heading", { name: "Admin Panel" })).toBeVisible();

  await page.goto("/en/admin/billing");
  await expect(page.getByRole("heading", { name: "Financial administration" })).toBeVisible();
  await expect(page.getByText("Recurring revenue", { exact: true })).toBeVisible();
  await expect(page.getByText("Financial trend", { exact: true })).toBeVisible();

  const sections: ReadonlyArray<{ tab: string; content: string | RegExp }> = [
    { tab: "Subscriptions", content: /^Subscription revenue by / },
    { tab: "Payments", content: /^Payments by / },
    { tab: "Refunds", content: "Provider refunds" },
    { tab: "Accounting", content: "Accounting ledger" },
    { tab: "Success Rate", content: /^Success rate by / },
    { tab: "Discounts", content: "Discounts" },
    { tab: "Products", content: "Products" },
    { tab: "Disputes", content: "Disputes" },
  ];

  for (const section of sections) {
    await page.getByRole("tab", { name: section.tab, exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: section.tab, exact: true });
    await expect(panel.getByText(section.content, { exact: typeof section.content === "string" }).first()).toBeVisible();
  }

  expect(pageErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});

test("authenticated non-admin is rejected by the admin console", async ({ page }) => {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(apiURL) && response.status() >= 500) {
      serverErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });

  await page.goto("/en/login");
  await page.locator('input[type="email"]').fill(userEmail);
  await page.locator('input[type="password"]').fill(userPassword);
  await submitSystemSignIn(page);

  await expect(page).toHaveURL(/\/en\/login(?:[/?#]|$)/);
  await expect(page.getByText("This account is not allowed to access the admin portal.", { exact: true })).toBeVisible();
  expect(pageErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});
