import "../support/mock-billing-catalog";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { auditEntries, backgroundEvents, emailDeliveries, emailTemplateSettings, user } from "@platform/platform-db";
import { emailPreviewSchema, emailTemplateCatalogSchema } from "@platform/contracts";
import type { AppEnv } from "../../src/context";
import { createEmailTemplateService } from "../../src/modules/email/template-service";
import { createEmailDeliveryService } from "../../src/modules/email/delivery";
import { createAdminService } from "../../src/modules/admin/service";
import { createAuditService } from "../../src/modules/audit/service";
import { registerAdminEmailRoutes } from "../../src/routes/admin-email";
import { createFixtureUser, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
let actor: typeof user.$inferSelect;
let templates: ReturnType<typeof createEmailTemplateService>;
const deliveryIds: string[] = [];
const eventIds: string[] = [];
const secret = "email-management-test-secret";

function deliveryService() {
  return createEmailDeliveryService({
    db: database.db,
    provider: { send: async () => { throw new Error("Integration tests must not send email"); } },
  });
}

function router() {
  const app = new Hono<AppEnv>();
  app.use("/*", async (c, next) => { c.set("authUser", { id: actor.id, role: "admin" }); await next(); });
  registerAdminEmailRoutes(app, {
    db: database.db, emailTemplateService: templates, emailDeliveryService: deliveryService(),
    adminService: createAdminService({ db: database.db, adminSecret: secret }),
    auditService: createAuditService({ db: database.db }),
  });
  return app;
}

describe("persisted email management", () => {
  let originalSettings: typeof emailTemplateSettings.$inferSelect[];
  beforeAll(async () => {
    database = openTestDatabase();
    originalSettings = await database.db.select().from(emailTemplateSettings);
  });
  afterEach(async () => {
    await database.db.delete(emailTemplateSettings).where(eq(emailTemplateSettings.updatedByUserId, actor.id));
    if (originalSettings.length) await database.db.insert(emailTemplateSettings).values(originalSettings).onConflictDoNothing();
    await database.db.delete(auditEntries).where(eq(auditEntries.actorId, actor.id));
    if (deliveryIds.length) await database.db.delete(emailDeliveries).where(inArray(emailDeliveries.id, deliveryIds.splice(0)));
    if (eventIds.length) await database.db.delete(backgroundEvents).where(inArray(backgroundEvents.id, eventIds.splice(0)));
    await database.db.delete(user).where(eq(user.id, actor.id));
  });
  afterAll(async () => { await database.sql.end(); });

  async function fixture() {
    actor = await createFixtureUser(database.db, "email-admin", { role: "admin" });
    templates = createEmailTemplateService(database.db, "Test App", "https://app.example.test");
    return templates.catalog();
  }

  it("persists overrides across service instances and leaves queued snapshots unchanged", async () => {
    const initial = await fixture();
    const before = await templates.render("verify-email", { name: "Alex", url: "https://app.example.test/verify?token=original" });
    const queued = await deliveryService().enqueue({ ...before, to: actor.email });
    deliveryIds.push(queued.id); eventIds.push(queued.outboxId);
    const template = initial.templates.find((entry) => entry.key === "verify-email")!;
    expect(await templates.save("verify-email", { ...template.content, subject: "Confirm {{appName}}" }, template.revision, actor.id)).toBe(true);
    expect(await templates.save("layout", { ...initial.layout.content, appName: "Custom App", footer: "Shared custom footer" }, initial.layout.revision, actor.id)).toBe(true);
    const restarted = createEmailTemplateService(database.db, "Test App", "https://app.example.test");
    for (const entry of (await restarted.catalog()).templates) {
      expect((await restarted.preview(entry.key)).html).toContain("Shared custom footer");
    }
    expect((await restarted.preview("verify-email")).subject).toBe("Confirm Custom App");
    const [snapshot] = await database.db.select().from(emailDeliveries).where(eq(emailDeliveries.id, queued.id));
    expect(snapshot).toMatchObject({ html: before.html, text: before.text, subject: before.subject });
  });

  it("allows exactly one concurrent save and rejects stale revisions", async () => {
    const initial = await fixture();
    const template = initial.templates[0];
    const results = await Promise.all([
      templates.save(template.key, template.content, template.revision, actor.id),
      templates.save(template.key, template.content, template.revision, actor.id),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await templates.save(template.key, template.content, template.revision, actor.id)).toBe(false);
    expect(await templates.save(template.key, template.content, template.revision + 1, actor.id)).toBe(true);
  });

  it("validates API requests, audits updates, restricts test recipients and redacts snapshots", async () => {
    const initial = await fixture();
    const app = router();
    const request = (path: string, body: unknown, method = "POST") => app.request(path, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const response = await app.request("/emails/templates");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const catalog = emailTemplateCatalogSchema.parse((await response.json()).data);
    expect(catalog.templates.map((entry) => entry.key)).toEqual(["verify-email", "reset-password", "magic-link"]);
    const template = catalog.templates[0];
    const content = { ...template.content, subject: "Test {{appName}}" };
    const update = { content, revision: template.revision, secret };
    expect((await request("/emails/templates/verify-email", { ...update, secret: "wrong" }, "PUT")).status).toBe(403);
    expect((await request("/emails/templates/verify-email", { content, revision: template.revision }, "PUT")).status).toBe(400);
    expect((await request("/emails/templates/unknown/preview", { content })).status).toBe(400);
    expect((await request("/emails/templates/verify-email/preview", { content: { ...content, description: "{{unsupported}}" } })).status).toBe(400);
    const sample = await request("/emails/templates/verify-email/preview", { content });
    expect(sample.status).toBe(200);
    expect(emailPreviewSchema.parse((await sample.json()).data).text).toContain("Alex Example");
    expect((await request("/emails/templates/verify-email", update, "PUT")).status).toBe(200);
    expect((await request("/emails/templates/verify-email", update, "PUT")).status).toBe(409);
    expect((await request("/emails/layout", {
      content: { ...initial.layout.content, appName: "Custom App" }, revision: initial.layout.revision, secret,
    }, "PUT")).status).toBe(200);
    expect((await request("/emails/templates/verify-email/test", { secret, to: "other@example.test" })).status).toBe(400);
    const testResponse = await request("/emails/templates/verify-email/test", { secret });
    expect(testResponse.status).toBe(202);
    const id = (await testResponse.json()).data.id as string;
    deliveryIds.push(id);
    const events = await database.db.select().from(backgroundEvents).where(eq(backgroundEvents.dedupeKey, `email-delivery:${id}`));
    eventIds.push(...events.map((entry) => entry.id));
    const [email] = await database.db.select().from(emailDeliveries).where(eq(emailDeliveries.id, id));
    expect(email).toMatchObject({ to: actor.email, subject: "[TEST] Test Custom App", status: "pending" });
    expect(email.text).not.toContain("token=");
    const queued = await deliveryService().enqueue({
      to: actor.email, subject: "Snapshot",
      html: '<a href="https://app.example.test/verify?token=private-token">Verify</a>',
      text: "https://app.example.test/verify?token=private-token",
    });
    deliveryIds.push(queued.id); eventIds.push(queued.outboxId);
    const snapshot = await app.request(`/emails/deliveries/${queued.id}`);
    expect(snapshot.status).toBe(200);
    const snapshotBody = await snapshot.text();
    expect(snapshotBody).not.toContain("private-token");
    expect(snapshotBody).toContain("[link hidden]");
    expect((await app.request("/emails/deliveries/not-an-id")).status).toBe(400);
    expect((await app.request(`/emails/deliveries/${crypto.randomUUID()}`)).status).toBe(404);
    const audits = await database.db.select().from(auditEntries).where(eq(auditEntries.actorId, actor.id));
    expect(audits.map((entry) => entry.action)).toEqual(expect.arrayContaining([
      "email.template.update", "email.layout.update", "email.template.test", "email.delivery.preview",
    ]));
    expect(JSON.stringify(audits)).not.toContain(secret);
  });
});
