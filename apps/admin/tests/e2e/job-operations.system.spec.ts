import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { submitSystemSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const adminSecret = process.env.E2E_ADMIN_SECRET;
const databaseUrl = process.env.DATABASE_URL;
if (process.env.E2E_SYSTEM !== "1" || !email || !password || !adminSecret || !databaseUrl) {
  throw new Error("Run this suite through the test:e2e:admin:system script");
}
const failedRunId = crypto.randomUUID();
const deadLetterId = crypto.randomUUID();
const correlationId = `system-jobs-${crypto.randomUUID()}`;
const deliveryIds = [crypto.randomUUID(), crypto.randomUUID()];
const deliveryRunIds = [crypto.randomUUID(), crypto.randomUUID()];
const exportId = crypto.randomUUID();
const exportRunId = crypto.randomUUID();
const exportUserId = crypto.randomUUID();
const createdRunIds = new Set([failedRunId, deadLetterId, ...deliveryRunIds, exportRunId]);

async function expectFullWidthTabs(page: Page) {
  const tabs = await page.getByRole("tablist").boundingBox();
  const panel = await page.getByRole("tabpanel", { name: "Overview", exact: true }).boundingBox();
  if (!tabs || !panel) throw new Error("Operations navigation and overview must be visible");
  expect(Math.abs(tabs.x - panel.x)).toBeLessThan(1);
  expect(Math.abs(tabs.width - panel.width)).toBeLessThan(1);
}

test.beforeAll(async () => {
  const sql = postgres(databaseUrl);
  try {
    const data = sql.json({ triggerType: "manual", payload: {}, correlationId, sourceEventId: null, createdByUserId: null });
    const error = sql.json({ message: "System-test failed job" });
    await sql`insert into pgboss.job (id, name, state, data, retry_limit, started_on, completed_on, output)
      values (${failedRunId}, 'platform-deliver-email', 'failed', ${data}::jsonb, 0, now(), now(), ${error}::jsonb)`;
    await sql`insert into pgboss.job (id, name, data, source_name, source_id, source_root_id, source_output)
      values (${deadLetterId}, 'platform-dead-letter', ${data}::jsonb, 'platform-deliver-email', ${failedRunId}, ${failedRunId}, ${error}::jsonb)`;
    for (const [index, id] of deliveryIds.entries()) {
      await sql`insert into email_deliveries (id, "to", subject, html)
        values (${id}, ${`queued-${index}@example.test`}, ${`Queued email ${index}`}, '<p>Private email body</p>')`;
      const envelope = sql.json({ triggerType: "event", payload: { deliveryId: id }, correlationId });
      await sql`insert into pgboss.job (id, name, data, start_after)
        values (${deliveryRunIds[index]}, 'platform-deliver-email', ${envelope}::jsonb, now() + interval '2 hours')`;
    }
    await sql`insert into "user" (id, name, email, email_verified, role)
      values (${exportUserId}, 'Queue export fixture', ${`${exportUserId}@example.test`}, true, 'user')`;
    await sql`insert into user_data_export_request (id, user_id) values (${exportId}, ${exportUserId})`;
    const exported = sql.json({ triggerType: "event", payload: { exportId, userId: exportUserId }, correlationId });
    await sql`insert into pgboss.job (id, name, data, start_after)
      values (${exportRunId}, 'platform-generate-privacy-export', ${exported}::jsonb, now() + interval '2 hours')`;
  } finally { await sql.end(); }
});

test.afterAll(async () => {
  const sql = postgres(databaseUrl);
  try {
    await sql`delete from pgboss.job where id in ${sql([...createdRunIds])} or data->>'correlationId' = ${correlationId}`;
    await sql`delete from email_deliveries where id in ${sql(deliveryIds)}`;
    await sql`delete from "user" where id = ${exportUserId}`;
  }
  finally { await sql.end(); }
});

test("administrator sees schedules and failures, runs a job, and redrives a dead letter", async ({ page }) => {
  await page.goto("/en/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await submitSystemSignIn(page);
  await expect(page).toHaveURL(/\/en\/admin\/overview(?:[/?#]|$)/);
  await page.goto("/en/admin/error-codes");
  await expect(page.getByRole("heading", { name: "Error codes", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Search codes, meaning or guidance", exact: true }).fill("[INVALID_EMAIL_OR_PASSWORD]");
  const reference = page.getByRole("table", { name: "Error codes", exact: true });
  await expect(reference.getByRole("row")).toHaveCount(2);
  await expect(reference).toContainText("[INVALID_CREDENTIALS]");
  await reference.getByRole("link", { name: "View logs", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/admin\/logs\?errorCode=INVALID_CREDENTIALS$/);
  await expect(page.getByRole("textbox", { name: "Filter loaded logs by error code or request ID", exact: true })).toHaveValue("INVALID_CREDENTIALS");
  await page.goto("/en/admin/operations");
  const overview = page.getByRole("tabpanel", { name: "Overview", exact: true });
  const matrix = overview.getByRole("table", { name: "Work queue matrix", exact: true });
  await expect(matrix).toBeVisible();
  await expectFullWidthTabs(page);
  await expect(matrix.getByRole("row")).toHaveCount(11);
  await expect(overview.getByRole("table", { name: "Dispatch and delivery", exact: true })).toBeVisible();
  await expect(overview.getByText(/dead-lettered jobs await intervention/)).toBeVisible();
  await expect(overview.getByText(/No live pg-boss workers are reporting/)).toHaveCount(0);
  await expect(page.getByLabel("Search activity", { exact: true })).toHaveCount(0);
  await expect(overview.getByRole("table", { name: "Worker diagnostics", exact: true })).not.toBeVisible();
  await overview.getByText("Worker diagnostics", { exact: true }).click();
  await expect(overview.getByRole("table", { name: "Worker diagnostics", exact: true })).toBeVisible();
  await overview.getByText("Worker diagnostics", { exact: true }).click();
  const desktop = page.viewportSize();
  if (!desktop) throw new Error("This suite requires a configured desktop viewport");
  await page.setViewportSize({ width: desktop.width, height: 1440 });
  await page.getByRole("heading", { name: "Operations", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("operations-overview.png"), fullPage: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({ path: test.info().outputPath("operations-overview-dark.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("heading", { name: "Operations", exact: true }).scrollIntoViewIfNeeded();
  await expect(matrix).toBeVisible();
  await expectFullWidthTabs(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({ path: test.info().outputPath("operations-overview-mobile.png"), fullPage: true });
  await page.setViewportSize(desktop);
  await page.emulateMedia({ colorScheme: "light" });
  await page.getByRole("tab", { name: "Schedules", exact: true }).click();
  const scheduled = page.getByRole("tabpanel", { name: "Schedules", exact: true });
  const checkout = scheduled.getByRole("row").filter({ hasText: "platform-expire-checkout-intents" }).filter({ has: page.getByRole("button", { name: "Run now", exact: true }) });
  await expect(checkout).toBeVisible();
  await expect(checkout).toContainText("13 * * * *");
  await expect(scheduled.getByRole("table", { name: "Work queue matrix", exact: true })).toHaveCount(0);
  await expect(scheduled.getByText("Email delivery", { exact: true })).toHaveCount(0);
  await expect(scheduled.getByText("Live workers", { exact: true })).toHaveCount(0);
  await checkout.getByRole("button", { name: "Run now", exact: true }).click();
  await page.getByLabel("Admin secret", { exact: true }).fill(adminSecret);
  const runResponse = page.waitForResponse((response) => response.url().endsWith("/platform-expire-checkout-intents/run") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  const run = await (await runResponse).json();
  expect(run.success).toBe(true);
  createdRunIds.add(run.data.id);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const sql = postgres(databaseUrl);
  try {
    await expect.poll(async () => (await sql`select state from pgboss.job where id = ${run.data.id}`)[0]?.state).toBe("completed");
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await matrix.getByRole("button", { name: /^Email delivery: Queued \(/ }).click();
    const work = page.getByRole("tabpanel", { name: "Work items", exact: true });
    await expect(page).toHaveURL(/jobKey=platform-deliver-email.*jobStatus=created/);
    await page.goBack();
    await expect(page.getByRole("tab", { name: "Overview", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(matrix).toBeVisible();
    await matrix.getByRole("button", { name: /^Email delivery: Queued \(/ }).click();
    await expect(work).toBeVisible();
    await expect(work.getByRole("table", { name: "Work queue matrix", exact: true })).toHaveCount(0);
    await expect(work.getByText("Live workers", { exact: true })).toHaveCount(0);
    const items = work.getByRole("table", { name: "Individual work items", exact: true });
    for (const [index, id] of deliveryRunIds.entries()) {
      const delivery = items.getByRole("row").filter({ hasText: id });
      await expect(delivery).toContainText(`Queued email ${index}`);
      await expect(delivery).toContainText(`queued-${index}@example.test`);
      await expect(delivery).toContainText(deliveryIds[index]);
      await expect(delivery).toContainText("Source status: pending");
      await expect(delivery.getByText("Queued", { exact: true })).toBeVisible();
    }
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await matrix.getByRole("button", { name: /^Privacy export: Queued \(/ }).click();
    await expect(page).toHaveURL(/jobKey=platform-generate-privacy-export.*jobStatus=created/);
    const exported = items.getByRole("row").filter({ hasText: exportRunId });
    await expect(exported).toContainText("Privacy export");
    await expect(exported).toContainText(exportId);
    await expect(exported).toContainText(exportUserId);
    await expect(items).not.toContainText(deliveryRunIds[0]);
    await exported.getByRole("button", { name: "Inspect", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Execution: Queued");
    await expect(page.getByRole("dialog")).toContainText(exportId);
    await expect(page.getByRole("dialog").locator("details")).not.toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Email log", exact: true }).click();
    const emailLog = page.getByRole("tabpanel", { name: "Email log", exact: true });
    await expect(page.getByLabel("Event name", { exact: true })).toHaveCount(0);
    await page.getByLabel("Search email deliveries", { exact: true }).fill("queued-0@example.test");
    await emailLog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page).toHaveURL(/emailText=queued-0%40example.test/);
    await expect(emailLog).toContainText("Queued email 0");
    await expect(emailLog).not.toContainText("Queued email 1");
    await emailLog.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Email log", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page).not.toHaveURL(/emailText=/);
    await expect(emailLog).toContainText("Queued email 0");
    await expect(emailLog).toContainText("Queued email 1");
    await page.getByRole("tab", { name: "Event outbox", exact: true }).click();
    await expect(page.getByLabel("Event name", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Search email deliveries", { exact: true })).toHaveCount(0);
    await page.getByRole("tab", { name: "Activity", exact: true }).click();
    await expect(page.getByLabel("Search activity", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Event name", { exact: true })).toHaveCount(0);
    await page.goto("/en/admin/operations?tab=job-runs&jobKey=platform-dead-letter&jobStatus=created");
    const runs = page.getByRole("tabpanel", { name: "Work items", exact: true });
    const failed = runs.getByRole("row").filter({ hasText: "System-test failed job" });
    await expect(failed).toBeVisible();
    await expect(failed).toContainText("Dead letter");
    await failed.getByRole("button", { name: "Inspect", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText(deadLetterId);
    await page.keyboard.press("Escape");
    await failed.getByRole("button", { name: "Redrive", exact: true }).click();
    await page.getByLabel("Admin secret", { exact: true }).fill(adminSecret);
    const redriveResponse = page.waitForResponse((response) => response.url().endsWith(`/${deadLetterId}/redrive`) && response.request().method() === "POST");
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    const redriven = await (await redriveResponse).json();
    expect(redriven.success).toBe(true);
    expect(redriven.data).toEqual({ affected: 1, jobId: null });
    expect((await sql`select state from pgboss.job where id = ${failedRunId}`)[0]?.state).toBe("failed");
    await expect.poll(async () => (await sql`select state from pgboss.job where name = 'platform-deliver-email' and source_root_id = ${failedRunId}`)[0]?.state).toBe("retry");
    await page.goto("/en/admin/operations?tab=job-runs&jobKey=platform-deliver-email&jobStatus=retry");
    await expect(page.getByRole("table", { name: "Individual work items", exact: true }).getByText("Retry scheduled", { exact: true })).toBeVisible();
  } finally { await sql.end(); }
});
