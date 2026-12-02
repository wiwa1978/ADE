import { and, eq } from "drizzle-orm";
import {
  emailLayoutSchema, emailTemplateContentSchema, type EmailLayout, type EmailPreview,
  type EmailTemplateCatalog, type EmailTemplateContent, type EmailTemplateKey,
} from "@platform/contracts/wire";
import { emailTemplateSettings, type PlatformDb } from "@platform/platform-db";
import { buildActionEmail } from "./templates";

export const emailTemplateDefinitions: Record<EmailTemplateKey, { label: string; content: EmailTemplateContent }> = {
  "verify-email": {
    label: "Verify email",
    content: { subject: "Verify your email", title: "Verify your email", description: "Welcome to {{appName}}! Confirm your email address to finish setting up your account.", actionLabel: "Verify your email" },
  },
  "reset-password": {
    label: "Reset password",
    content: { subject: "Reset your password", title: "Reset your password", description: "We received a request to reset your password. Choose a new password using the button below.", actionLabel: "Reset your password" },
  },
  "magic-link": {
    label: "Magic link",
    content: { subject: "Your magic link", title: "Sign in to your account", description: "Use this secure, one-time link to sign in. No password is needed.", actionLabel: "Sign in to your account" },
  },
};

export type EmailTemplateData = { name?: string | null; url: string };

export function renderEmailTemplate(layout: EmailLayout, content: EmailTemplateContent, data: EmailTemplateData): EmailPreview {
  const variables = { appName: layout.appName, name: data.name ?? "there" };
  const interpolate = (value: string) => value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: keyof typeof variables) => variables[key]);
  const action = new URL(data.url);
  if (!["http:", "https:"].includes(action.protocol)) throw new Error("Invalid email action URL");
  return {
    subject: interpolate(content.subject).replace(/[\r\n]/g, " "),
    ...buildActionEmail({
      ...layout,
      greetingName: data.name,
      instruction: interpolate(content.actionLabel),
      title: interpolate(content.title),
      description: interpolate(content.description),
      url: action.toString(),
    }),
  };
}

export function createEmailTemplateService(db: PlatformDb, appName: string, applicationUrl: string) {
  const defaultLayout: EmailLayout = { appName, logoUrl: "", accentColor: "#111827", footer: "If you did not request this email, you can safely ignore it." };

  async function catalog(): Promise<EmailTemplateCatalog> {
    const rows = await db.select().from(emailTemplateSettings);
    const layout = rows.find((row) => row.key === "layout");
    return {
      layout: { content: layout ? emailLayoutSchema.parse(layout.content) : defaultLayout, revision: layout?.revision ?? 0, updatedAt: layout?.updatedAt.toISOString() ?? null },
      templates: Object.entries(emailTemplateDefinitions).map(([key, definition]) => {
        const stored = rows.find((row) => row.key === key);
        return { key: key as EmailTemplateKey, label: definition.label, content: stored ? emailTemplateContentSchema.parse(stored.content) : definition.content, revision: stored?.revision ?? 0, updatedAt: stored?.updatedAt.toISOString() ?? null };
      }),
    };
  }

  async function save(key: EmailTemplateKey | "layout", content: EmailLayout | EmailTemplateContent, revision: number, actorId: string) {
    const validated = key === "layout" ? emailLayoutSchema.parse(content) : emailTemplateContentSchema.parse(content);
    const values = { content: validated, revision: revision + 1, updatedByUserId: actorId, updatedAt: new Date() };
    const rows = revision === 0
      ? await db.insert(emailTemplateSettings).values({ key, ...values }).onConflictDoNothing().returning()
      : await db.update(emailTemplateSettings).set(values).where(and(
        eq(emailTemplateSettings.key, key), eq(emailTemplateSettings.revision, revision),
      )).returning();
    return rows.length > 0;
  }

  async function render(key: EmailTemplateKey, data: EmailTemplateData, content?: EmailTemplateContent, layout?: EmailLayout) {
    const settings = await catalog();
    const template = settings.templates.find((entry) => entry.key === key)!;
    return renderEmailTemplate(layout ?? settings.layout.content, content ?? template.content, data);
  }

  async function preview(key: EmailTemplateKey, content?: EmailTemplateContent, layout?: EmailLayout) {
    return render(key, { name: "Alex Example", url: new URL("/dashboard", applicationUrl).toString() }, content, layout);
  }
  return { catalog, save, render, preview };
}

export function redactEmailPreview(value: string) {
  return value.replace(/https?:\/\/[^\s<>"']+/gi, "[link hidden]").replace(/\b(token|password|secret|code)=([^\s&<>"']+)/gi, "$1=[redacted]");
}
