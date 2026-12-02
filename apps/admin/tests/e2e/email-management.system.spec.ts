import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { systemApiSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const secret = process.env.E2E_ADMIN_SECRET;
const databaseUrl = process.env.TEST_DATABASE_URL;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";
if (process.env.E2E_SYSTEM !== "1" || !email || !password || !secret || !databaseUrl) throw new Error("Use test:e2e:admin:system");

test("platform admin edits shared branding and templates and previews redacted mail logs", async ({ page }) => {
  const sql = postgres(databaseUrl, { max: 1 });
  const deliveryId = crypto.randomUUID();
  const missingMessages: string[] = [];
  page.on("console", (message) => { if (message.text().includes("MISSING_MESSAGE")) missingMessages.push(message.text()); });
  try {
    await sql`insert into email_deliveries (id, "to", subject, html, text, status, sent_at)
      values (${deliveryId}, 'snapshot@example.test', 'Email snapshot system test',
        '<html><head></head><body><p>Historical message</p><a href="https://example.test/verify?token=private-system-token">Verify</a></body></html>',
        'https://example.test/verify?token=private-system-token', 'sent', now())`;
    expect((await systemApiSignIn(page, `${apiURL}/admin-auth/sign-in/email`, { email, password })).status()).toBe(200);
    await page.goto("/en/admin/emails");
    await expect(page.getByRole("heading", { name: "Email management" })).toBeVisible();
    await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Verify your email");
    await expect(page.frameLocator('iframe[title="Email preview"]').getByRole("heading", { name: "Verify your email" })).toBeVisible();
    await page.getByLabel("Subject", { exact: true }).fill("Confirm {{appName}} address");
    await page.getByRole("button", { name: "Preview draft" }).click();
    await expect(page.getByText("Confirm Notes address", { exact: true })).toBeVisible();
    await page.getByLabel("Admin action secret").fill(secret);
    await page.getByRole("button", { name: "Save template" }).click();
    await expect(page.getByText(/Revision 1/)).toBeVisible();

    await page.getByRole("tab", { name: "Shared layout" }).click();
    await page.getByLabel("Brand name").fill("System Notes");
    await page.getByLabel("Footer", { exact: true }).fill("Shared system footer");
    await page.getByRole("button", { name: "Preview layout" }).click();
    await expect(page.frameLocator('iframe[title="Email preview"]').getByText("Shared system footer")).toBeVisible();
    await page.getByLabel("Admin action secret").fill(secret);
    await page.getByRole("button", { name: "Save shared layout" }).click();
    await expect(page.getByLabel("Admin action secret")).toHaveValue("");
    await page.reload();
    await expect(page.getByLabel("Subject", { exact: true })).toHaveValue("Confirm {{appName}} address");
    await expect(page.frameLocator('iframe[title="Email preview"]').getByText("System Notes", { exact: true })).toBeVisible();

    await page.getByRole("tab", { name: "Mail logs" }).click();
    await page.getByRole("textbox", { name: "Search recipient or subject" }).fill("snapshot@example.test");
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    const row = page.getByRole("row").filter({ hasText: "Email snapshot system test" });
    await expect(row).toContainText("sent");
    await row.getByRole("button", { name: "Preview", exact: true }).click();
    const frame = page.frameLocator('iframe[title="Email preview"]');
    await expect(frame.getByText("Historical message")).toBeVisible();
    await expect(frame.locator("body")).not.toContainText("private-system-token");
    const iframe = page.getByTitle("Email preview");
    expect(await iframe.getAttribute("sandbox")).toBe("");
    expect(await iframe.getAttribute("srcdoc")).not.toContain("private-system-token");
    expect(await iframe.getAttribute("srcdoc")).toContain("img-src 'none'");
    expect(missingMessages).toEqual([]);
  } finally {
    await sql`delete from email_deliveries where id=${deliveryId}`;
    await sql`delete from email_template_settings where key in ('layout', 'verify-email')`;
    await sql`delete from audit_entries where action like 'email.%' and (target_id in ('layout', 'verify-email') or target_id=${deliveryId})`;
    await sql.end();
  }
});
