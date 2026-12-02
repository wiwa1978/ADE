import { z } from "zod";

export const emailTemplateKeySchema = z.enum([
  "verify-email", "reset-password", "magic-link",
]);
export type EmailTemplateKey = z.infer<typeof emailTemplateKeySchema>;

const templateText = (max: number) => z.string().trim().min(1).max(max).refine(
  (value) => !value.includes("<") && !value.includes(">") &&
    [...value.matchAll(/\{\{(.*?)\}\}/g)].every((match) => ["appName", "name"].includes(match[1].trim())) &&
    !value.replace(/\{\{\s*(appName|name)\s*\}\}/g, "").includes("{{"),
  "Use plain text and only the supported template variables",
);

export const emailTemplateContentSchema = z.object({
  subject: templateText(200),
  title: templateText(200),
  description: templateText(4000),
  actionLabel: templateText(100),
}).strict();
export type EmailTemplateContent = z.infer<typeof emailTemplateContentSchema>;

export const emailLayoutSchema = z.object({
  appName: z.string().trim().min(1).max(100),
  logoUrl: z.union([z.literal(""), z.string().url().max(1000).refine((value) => new URL(value).protocol === "https:", "Logo must use HTTPS")]),
  footer: z.string().trim().min(1).max(500),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
}).strict();
export type EmailLayout = z.infer<typeof emailLayoutSchema>;
export const emailTemplateRecordSchema = z.object({
  key: emailTemplateKeySchema,
  label: z.string(),
  content: emailTemplateContentSchema,
  revision: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
});
export type EmailTemplateRecord = z.infer<typeof emailTemplateRecordSchema>;
export const emailTemplateCatalogSchema = z.object({
  layout: z.object({ content: emailLayoutSchema, revision: z.number().int().nonnegative(), updatedAt: z.string().nullable() }),
  templates: z.array(emailTemplateRecordSchema),
});
export type EmailTemplateCatalog = z.infer<typeof emailTemplateCatalogSchema>;
export const emailPreviewSchema = z.object({ subject: z.string(), html: z.string(), text: z.string() });
export type EmailPreview = z.infer<typeof emailPreviewSchema>;
export const emailTemplateUpdateSchema = z.object({
  secret: z.string().min(1).max(500),
  revision: z.number().int().min(0),
  content: emailTemplateContentSchema,
}).strict();
export const emailLayoutUpdateSchema = emailTemplateUpdateSchema.extend({ content: emailLayoutSchema });
export const emailTemplatePreviewSchema = z.object({ content: emailTemplateContentSchema.optional(), layout: emailLayoutSchema.optional() }).strict();
export const emailTemplateTestSchema = z.object({ secret: z.string().min(1).max(500) }).strict();
