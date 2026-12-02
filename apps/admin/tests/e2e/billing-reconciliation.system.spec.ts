import { expect, test } from "@playwright/test";
import { submitSystemSignIn } from "./system-sign-in";
import postgres from "postgres";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const adminSecret = process.env.E2E_ADMIN_SECRET;
const databaseUrl = process.env.DATABASE_URL;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";

if (process.env.E2E_SYSTEM !== "1" || !email || !password || !adminSecret || !databaseUrl) {
  throw new Error("Run this suite through the test:e2e:admin:system script");
}

const provider = `system-drift-${Date.now()}`;
const resourceId = `pay_system_${Date.now()}`;

/**
 * Seeded directly rather than by running reconciliation: the system stack has no payment provider
 * to drift against, and this suite is about the operator surface, not about detection.
 */
test.beforeAll(async () => {
  const sql = postgres(databaseUrl);
  const checkedAt = new Date();
  try {
    await sql`
      insert into billing_reconciliation_runs
        (provider, checked_at, window_start, issue_count, unresolved_count,
         repairs_attempted, repairs_succeeded, repairs_failed, repairs_unrepairable, counts)
      values (${provider}, ${checkedAt}, ${new Date(checkedAt.getTime() - 86_400_000)}, 3, 1, 2, 2, 0, 1, ${sql.json({ providerPayments: 12 })})
    `;
    await sql`
      insert into billing_reconciliation_issues
        (provider, type, resource_id, local_resource_type, message, status, unrepairable, first_seen_at, last_seen_at)
      values (${provider}, 'missing_local_payment', ${resourceId}, null,
              'Provider payment has no local record.', 'open', true, ${checkedAt}, ${checkedAt})
    `;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = postgres(databaseUrl);
  try {
    await sql`delete from billing_reconciliation_issues where provider = ${provider}`;
    await sql`delete from billing_reconciliation_runs where provider = ${provider}`;
  } finally {
    await sql.end();
  }
});

test("administrator sees unrepairable billing drift and can acknowledge it", async ({ page }) => {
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

  await page.goto("/en/admin/operations");
  await page.getByRole("tab", { name: "Billing drift", exact: true }).click();

  const panel = page.getByRole("tabpanel", { name: "Billing drift", exact: true });
  await expect(panel.getByText("Latest reconciliation run")).toBeVisible();
  await expect(panel.getByText("Needs an operator")).toBeVisible();

  const row = panel.getByRole("row").filter({ hasText: resourceId });
  await expect(row).toBeVisible();
  // The badge is the whole point of the `unrepairable` column: a retry will never clear this row.
  await expect(row.getByText("manual", { exact: true })).toBeVisible();

  await row.getByRole("button", { name: "Acknowledge", exact: true }).click();
  await page.getByLabel("Note (optional)").fill("Clawback raised with the provider");
  await page.getByLabel("Admin secret").fill("incorrect-operator-secret");
  await page.getByRole("button", { name: "Acknowledge", exact: true }).last().click();
  await expect(page.getByRole("alert")).toContainText("Invalid secret key provided.");
  // Failed confirmation must leave the financial record open and the dialog recoverable.
  const sql = postgres(databaseUrl);
  try { expect((await sql`select status from billing_reconciliation_issues where resource_id=${resourceId}`)[0]?.status).toBe("open"); }
  finally { await sql.end(); }
  await page.getByLabel("Admin secret").fill(adminSecret);
  await page.getByRole("button", { name: "Acknowledge", exact: true }).last().click();

  // The open queue is what pages an operator, so an acknowledged issue has to leave it.
  await expect(panel.getByRole("row").filter({ hasText: resourceId })).toHaveCount(0);

  await page.goto("/en/admin/operations?driftStatus=acknowledged");
  await page.getByRole("tab", { name: "Billing drift", exact: true }).click();
  const acknowledgedPanel = page.getByRole("tabpanel", { name: "Billing drift", exact: true });
  const acknowledgedRow = acknowledgedPanel.getByRole("row").filter({ hasText: resourceId });
  await expect(acknowledgedRow).toBeVisible();
  await expect(acknowledgedRow.getByText("acknowledged", { exact: true })).toBeVisible();

  expect(pageErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});
