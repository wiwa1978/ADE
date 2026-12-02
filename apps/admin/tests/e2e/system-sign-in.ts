import { test, type Page } from "@playwright/test";
import { inArray } from "drizzle-orm";
import { rateLimitBuckets } from "@platform/platform-db";
import { openTestDatabase, rateLimitKey } from "../../../api/tests/support/database";

const isolatedCredentialFixtures = new Set<string>();
/** Independent journeys share two seeded identities, but must not inherit each other's guesses. */
async function isolateCredentialFixture(email: string) {
  if (process.env.E2E_SYSTEM !== "1") throw new Error("System sign-in requires the disposable system-test harness");
  if (![process.env.E2E_ADMIN_EMAIL, process.env.E2E_USER_EMAIL].includes(email)) return;
  const key = `${test.info().testId}:${email}`;
  if (isolatedCredentialFixtures.has(key)) return;
  const database = openTestDatabase();
  try {
    await database.db.delete(rateLimitBuckets).where(inArray(rateLimitBuckets.key,
      ["/auth/sign-in/email", "/admin-auth/sign-in/email"].map(path => rateLimitKey(`POST:${path}:account:${email.toLowerCase()}`)),
    ));
    isolatedCredentialFixtures.add(key);
  } finally { await database.sql.end(); }
}

async function waitForSignInRetry(headers: Record<string, string>) {
  const seconds = Number(headers["retry-after"] ?? headers["x-retry-after"] ?? "11");
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 60) throw new Error("Unexpected sign-in Retry-After");
  await new Promise(resolve => setTimeout(resolve, seconds * 1000 + 100));
}

export async function systemApiSignIn(page: Page, url: string, data: { email: string; password: string }) {
  await isolateCredentialFixture(data.email);
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await page.context().request.post(url, { data });
    if (response.status() !== 429) return response;
    await waitForSignInRetry(response.headers());
  }
  throw new Error("Sign-in remained throttled after bounded retries");
}

/** The real stack keeps its sign-in throttle enabled, including in browser tests. */
export async function submitSystemSignIn(page: Page) {
  await isolateCredentialFixture(await page.locator('input[type="email"]').inputValue());
  const password = await page.locator('input[type="password"]').inputValue();
  for (let attempt = 0; attempt < 3; attempt++) {
    // The UI clears credentials after a failed attempt.
    if (attempt) await page.locator('input[type="password"]').fill(password);
    const responsePromise = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/sign-in/email"));
    await page.locator('form button[type="submit"]').first().click();
    const response = await responsePromise;
    if (response.status() !== 429) return;
    await waitForSignInRetry(response.headers());
  }
  throw new Error("Sign-in remained throttled after bounded retries");
}
