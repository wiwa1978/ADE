import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { systemApiSignIn } from "./system-sign-in";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const secret = process.env.E2E_ADMIN_SECRET;
const databaseUrl = process.env.TEST_DATABASE_URL;
const apiURL = process.env.PLAYWRIGHT_API_URL ?? "http://127.0.0.1:18787";
const webURL = process.env.PLAYWRIGHT_WEB_URL ?? "http://127.0.0.1:13100";
const adminId = "10000000-0000-4000-8000-000000000001";
if (
  process.env.E2E_SYSTEM !== "1" ||
  !email ||
  !password ||
  !secret ||
  !databaseUrl
)
  throw new Error("Use test:e2e:admin:system");

test.afterEach(async () => {
  const sql = postgres(databaseUrl);
  try {
    await sql`update "user" set full_product_access=false where id=${adminId}`;
    await sql`delete from audit_entries where target_id=${adminId} and action='admin.user.full_product_access.update'`;
  } finally {
    await sql.end();
  }
});

test("owner grants and revokes full product access through the admin UI", async ({
  page,
  browser,
}, testInfo) => {
  const sql = postgres(databaseUrl);
  const productContext = await browser.newContext();
  const productPage = await productContext.newPage();
  const previewNote = () => productPage.request.post(`${apiURL}/api/v1/notes/preview`, {
    headers: { origin: webURL, "idempotency-key": crypto.randomUUID() },
    data: { text: "An authorized note preview" },
  });
  let releaseRefresh: (() => void) | undefined;
  const missingMessages: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("MISSING_MESSAGE"))
      missingMessages.push(message.text());
  });
  try {
    expect(
      (
        await systemApiSignIn(page, `${apiURL}/admin-auth/sign-in/email`, {
          email,
          password,
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await systemApiSignIn(productPage, `${apiURL}/auth/sign-in/email`, {
          email,
          password,
        })
      ).status(),
    ).toBe(200);
    expect(
      (await previewNote()).status(),
    ).toBe(402);

    // The flag is not an editable Better Auth profile field. A customer cannot self-grant it.
    const injection = await productPage.request.post(
      `${apiURL}/auth/update-user`,
      {
        headers: { origin: webURL },
        data: { name: "System Test Administrator", fullProductAccess: true },
      },
    );
    expect([200, 400]).toContain(injection.status());
    expect(
      (await sql`select full_product_access from "user" where id=${adminId}`)[0]
        ?.full_product_access,
    ).toBe(false);

    await page.goto(`/en/admin/users/${adminId}`);
    const card = page
      .locator('[data-slot="card"]')
      .filter({
        has: page.getByRole("switch", {
          name: "Full product access",
          exact: true,
        }),
      });
    await expect(card.getByText("Normal billing rules apply.")).toBeVisible();
    await card.getByRole("switch").click();
    await card
      .getByLabel("Admin secret", { exact: true })
      .fill("incorrect-secret");
    await card
      .getByRole("button", { name: "Save product access", exact: true })
      .click();
    await expect(card.getByRole("alert")).toBeVisible();
    expect(
      (await sql`select full_product_access from "user" where id=${adminId}`)[0]
        ?.full_product_access,
    ).toBe(false);
    // A delayed server refresh must not discard a second edit after the save.
    const refreshHeld = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted!: () => void;
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    await page.route(
      (url) =>
        url.pathname === `/en/admin/users/${adminId}` &&
        url.searchParams.has("_rsc"),
      async (route) => {
        const response = await route.fetch();
        markRefreshStarted();
        await refreshHeld;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await card.getByLabel("Admin secret", { exact: true }).fill(secret);
    await card
      .getByRole("button", { name: "Save product access", exact: true })
      .click();
    await expect(
      card.getByText("Full product access is enabled."),
    ).toBeVisible();
    await refreshStarted;
    await expect(card.getByRole("switch")).toBeDisabled();
    releaseRefresh?.();
    await expect(card.getByRole("switch")).toBeEnabled();
    expect(
      (await previewNote()).status(),
    ).toBe(200);
    const configuration = await (
      await productPage.request.get(`${apiURL}/me/application-config`)
    ).json();
    expect(configuration.data.capabilities).toContain("notes.preview");
    expect(configuration.data.capabilities).toContain(
      "notes.export",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(card.getByRole("switch")).toBeChecked();
    expect(
      await card.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await card.screenshot({
      path: testInfo.outputPath("full-product-access-mobile.png"),
    });

    await card.getByRole("switch").click();
    await card.getByLabel("Admin secret", { exact: true }).fill(secret);
    await card
      .getByRole("button", { name: "Save product access", exact: true })
      .click();
    await expect(card.getByText("Normal billing rules apply.")).toBeVisible();
    expect(
      (await previewNote()).status(),
    ).toBe(402);
    const entries =
      await sql`select before, after from audit_entries where target_id=${adminId} and action='admin.user.full_product_access.update' order by created_at`;
    expect(entries.map((entry) => entry.after)).toEqual([
      { fullProductAccess: true },
      { fullProductAccess: false },
    ]);
    expect(missingMessages).toEqual([]);
  } finally {
    releaseRefresh?.();
    // The runner may already have closed the browser after a test timeout.
    // Cleanup must not mask the original failed assertion or skip the SQL close.
    await Promise.allSettled([productContext.close(), sql.end()]);
  }
});
