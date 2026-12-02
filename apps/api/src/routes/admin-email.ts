import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import {
  emailLayoutUpdateSchema, emailTemplateKeySchema, emailTemplatePreviewSchema,
  emailTemplateTestSchema, emailTemplateUpdateSchema,
} from "@platform/contracts/wire";
import { emailDeliveries } from "@platform/platform-db";
import type { AppEnv } from "../context";
import type { PlatformServices } from "../bootstrap";
import { conflict, forbidden, notFound, validationError } from "../lib/http";
import { getAuditRequestContext } from "../modules/audit/service";
import { redactEmailPreview } from "../modules/email/template-service";

export function registerAdminEmailRoutes(router: Hono<AppEnv>, services: Pick<PlatformServices,
  "db" | "emailTemplateService" | "emailDeliveryService" | "adminService" | "auditService"
>) {
  router.use("/emails/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  router.get("/emails/templates", async (c) => c.json({ success: true, data: await services.emailTemplateService.catalog() }));

  router.put("/emails/layout", async (c) => {
    const parsed = emailLayoutUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return validationError(c, "Invalid email layout");
    if (!(await services.adminService.verifyAdminSecret(parsed.data.secret)).success) return forbidden(c, "Invalid admin secret");
    const saved = await services.emailTemplateService.save("layout", parsed.data.content, parsed.data.revision, c.get("authUser")!.id);
    if (!saved) return conflict(c, "Layout changed. Reload before saving.");
    await services.auditService.recordAuditEntry({ ...getAuditRequestContext(c), action: "email.layout.update", outcome: "success", targetType: "email_template", targetId: "layout", metadata: { revision: parsed.data.revision + 1 } });
    return c.json({ success: true, data: await services.emailTemplateService.catalog() });
  });

  router.put("/emails/templates/:key", async (c) => {
    const key = emailTemplateKeySchema.safeParse(c.req.param("key"));
    const parsed = emailTemplateUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!key.success || !parsed.success) return validationError(c, "Invalid email template");
    if (!(await services.adminService.verifyAdminSecret(parsed.data.secret)).success) return forbidden(c, "Invalid admin secret");
    const saved = await services.emailTemplateService.save(key.data, parsed.data.content, parsed.data.revision, c.get("authUser")!.id);
    if (!saved) return conflict(c, "Template changed. Reload before saving.");
    await services.auditService.recordAuditEntry({ ...getAuditRequestContext(c), action: "email.template.update", outcome: "success", targetType: "email_template", targetId: key.data, metadata: { revision: parsed.data.revision + 1 } });
    return c.json({ success: true, data: await services.emailTemplateService.catalog() });
  });

  router.post("/emails/templates/:key/preview", async (c) => {
    const key = emailTemplateKeySchema.safeParse(c.req.param("key"));
    const parsed = emailTemplatePreviewSchema.safeParse(await c.req.json().catch(() => null));
    if (!key.success || !parsed.success) return validationError(c, "Invalid email preview");
    return c.json({ success: true, data: await services.emailTemplateService.preview(key.data, parsed.data.content, parsed.data.layout) });
  });

  router.post("/emails/templates/:key/test", async (c) => {
    const key = emailTemplateKeySchema.safeParse(c.req.param("key"));
    const parsed = emailTemplateTestSchema.safeParse(await c.req.json().catch(() => null));
    if (!key.success || !parsed.success) return validationError(c, "Invalid test email request");
    if (!(await services.adminService.verifyAdminSecret(parsed.data.secret)).success) return forbidden(c, "Invalid admin secret");
    const actor = c.get("authUser")!;
    const user = await services.db.query.user.findFirst({ where: (users, { eq }) => eq(users.id, actor.id) });
    if (!user?.email) return notFound(c, "Admin account not found");
    const preview = await services.emailTemplateService.preview(key.data);
    const queued = await services.emailDeliveryService.enqueue({ ...preview, subject: `[TEST] ${preview.subject}`, to: user.email });
    await services.auditService.recordAuditEntry({ ...getAuditRequestContext(c), action: "email.template.test", outcome: "success", targetType: "email_delivery", targetId: queued.id, metadata: { template: key.data } });
    return c.json({ success: true, data: { id: queued.id } }, 202);
  });

  router.get("/emails/deliveries/:id", async (c) => {
    const parsed = z.string().uuid().safeParse(c.req.param("id"));
    if (!parsed.success) return validationError(c, "Invalid email delivery id");
    const [email] = await services.db.select().from(emailDeliveries).where(eq(emailDeliveries.id, parsed.data));
    if (!email) return notFound(c, "Email delivery not found");
    await services.auditService.recordAuditEntry({ ...getAuditRequestContext(c), action: "email.delivery.preview", outcome: "success", targetType: "email_delivery", targetId: email.id });
    return c.json({ success: true, data: {
      subject: email.subject, html: redactEmailPreview(email.html), text: redactEmailPreview(email.text ?? ""),
    } });
  });
}
