import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { submitSystemSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const userEmail = process.env.E2E_USER_EMAIL;
const userPassword = process.env.E2E_USER_PASSWORD;
const databaseUrl = process.env.DATABASE_URL;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";
const webURL = process.env.PLAYWRIGHT_WEB_URL ?? "http://127.0.0.1:13100";
if (process.env.E2E_SYSTEM !== "1" || !email || !password || !userEmail || !userPassword || !databaseUrl) {
  throw new Error("Run this suite through the test:e2e:admin:system script");
}
test.use({ timezoneId: "UTC" });

function expectedDateTime(
  value: Date,
  dateFormat: "MM/dd/yyyy" | "dd/MM/yyyy" | "yyyy-MM-dd",
  timeFormat: "12h" | "24h",
  timeZone = "UTC",
) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) throw new Error("Could not format the system-test job timestamp");
  const date = dateFormat === "yyyy-MM-dd" ? `${year}-${month}-${day}`
    : dateFormat === "MM/dd/yyyy" ? `${month}/${day}/${year}` : `${day}/${month}/${year}`;
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "2-digit", minute: "2-digit",
    hourCycle: timeFormat === "12h" ? "h12" : "h23",
  }).format(value).replace(/\s+/g, " ");
  return `${date} | ${time}`;
}

test("date and time preferences persist independently on both sites and format real work items", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/hydrat/i.test(message.text()) && message.type() === "error") errors.push(message.text());
  });
  const sql = postgres(databaseUrl);
  const id = crypto.randomUUID();
  const jobCreatedAt = new Date(Date.now() - 5_000);
  try {
    await sql`insert into pgboss.job (id, name, state, data, created_on, started_on, completed_on)
      values (${id}, 'platform-deliver-email', 'failed', ${sql.json({ triggerType: "manual", payload: {} })}::jsonb,
        ${jobCreatedAt.toISOString()}, ${jobCreatedAt.toISOString()}, ${new Date(jobCreatedAt.getTime() + 1_000).toISOString()})`;
    await page.goto("/en/login");
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await submitSystemSignIn(page);
    await expect(page).toHaveURL(/\/en\/admin\/overview/);

    const combinations = [
      { date: "MM/dd/yyyy", time: "12h" },
      { date: "dd/MM/yyyy", time: "24h" },
      { date: "yyyy-MM-dd", time: "12h" },
    ] as const;
    for (const preference of combinations) {
      const expectedExample = expectedDateTime(
        new Date("2026-11-23T17:45:00Z"), preference.date, preference.time,
      );
      const expectedRow = expectedDateTime(jobCreatedAt, preference.date, preference.time);
      await page.goto("/en/settings");
      await page.getByLabel("Date format", { exact: true }).selectOption(preference.date);
      await page.getByLabel("Time format", { exact: true }).selectOption(preference.time);
      await expect(page.getByText(`Example: ${expectedExample}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Save preferences", exact: true }).click();
      await expect(page.getByText("Date and time preferences saved.", { exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByLabel("Date format", { exact: true })).toHaveValue(preference.date);
      await expect(page.getByLabel("Time format", { exact: true })).toHaveValue(preference.time);
      await page.goto("/en/admin/operations?tab=job-runs&jobKey=platform-deliver-email&jobStatus=failed");
      const row = page.getByRole("row").filter({ hasText: id });
      await expect(row).toContainText(expectedRow);
    }

    const before = await sql`select date_format, time_format from "user" where email = ${email}`;
    expect(before[0]).toMatchObject({ date_format: "yyyy-MM-dd", time_format: "12h" });
    const rejected = await page.request.post(`${apiURL}/admin-auth/update-user`, {
      headers: { origin: new URL(page.url()).origin },
      data: { dateFormat: "arbitrary", timeFormat: "25h" },
    });
    expect(rejected.status()).toBe(400);

    await page.goto(`${webURL}/en/login`);
    await page.locator('input[type="email"]').fill(userEmail);
    await page.locator('input[type="password"]').fill(userPassword);
    await submitSystemSignIn(page);
    await expect(page).toHaveURL(/\/en\/dashboard/);
    await page.goto(`${webURL}/en/settings`);
    await expect(page.getByLabel("Date format", { exact: true })).toHaveValue("dd/MM/yyyy");
    await expect(page.getByLabel("Time format", { exact: true })).toHaveValue("24h");
    await page.getByLabel("Date format", { exact: true }).selectOption("yyyy-MM-dd");
    await page.getByLabel("Time format", { exact: true }).selectOption("12h");
    await page.getByRole("button", { name: "Save preferences", exact: true }).click();
    await expect(page.getByText("Date and time preferences saved.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Date format", { exact: true })).toHaveValue("yyyy-MM-dd");
    await expect(page.getByLabel("Time format", { exact: true })).toHaveValue("12h");
    const session = await page.request.get(`${apiURL}/me/session`);
    expect(await session.json()).toMatchObject({ success: true, data: { dateFormat: "yyyy-MM-dd", timeFormat: "12h" } });
    const sessions = await page.request.get(`${apiURL}/auth/list-sessions`);
    const records: { createdAt: string }[] = await sessions.json();
    expect(records.length).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Accounts", exact: true }).click();
    const createdAt = new Date(records[0].createdAt);
    const date = createdAt.toISOString().slice(0, 10);
    const time = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h12" }).format(createdAt);
    await expect(page.getByText(`${date} | ${time}`, { exact: true }).first()).toBeVisible();
    const westernContext = await browser.newContext({
      storageState: await page.context().storageState(), timezoneId: "America/Los_Angeles",
    });
    try {
      const westernPage = await westernContext.newPage();
      westernPage.on("pageerror", (error) => errors.push(error.message));
      await westernPage.goto(`${process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:13101"}/en/admin/operations?tab=job-runs&jobKey=platform-deliver-email&jobStatus=failed`);
      await expect(westernPage.getByRole("row").filter({ hasText: id })).toContainText(
        expectedDateTime(jobCreatedAt, "yyyy-MM-dd", "12h", "America/Los_Angeles"),
      );
    } finally { await westernContext.close(); }
    expect(errors).toEqual([]);
  } finally {
    await sql`delete from pgboss.job where id = ${id}`;
    await sql`update "user" set date_format = 'dd/MM/yyyy', time_format = '24h' where email in (${email}, ${userEmail})`;
    await sql.end();
  }
});
