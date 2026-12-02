import { describe, expect, it } from "vitest";
import { emailLayoutSchema, emailTemplateContentSchema, type EmailLayout } from "@platform/contracts/wire";
import { emailTemplateDefinitions, redactEmailPreview, renderEmailTemplate } from "../../../src/modules/email/template-service";

const layout: EmailLayout = {
  appName: "Notes", logoUrl: "https://app.example.test/logo.png",
  accentColor: "#123456", footer: "Thanks for using Notes",
};

describe("named email templates", () => {
  it.each(Object.entries(emailTemplateDefinitions))("renders %s with the same branding and safe content", (_, definition) => {
    const email = renderEmailTemplate(layout, definition.content, {
      name: '<script>alert("name")</script>',
      url: "https://app.example.test/action",
    });
    expect(email.html).toContain('src="https://app.example.test/logo.png"');
    expect(email.html).toContain("Thanks for using Notes");
    expect(email.html).toContain("background-color:#123456");
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img src=x");
    expect(email.html).not.toContain("{{");
    expect(email.text).not.toContain("<table");
    expect(email.text).toContain("https://app.example.test/action");
  });

  it("does not recursively interpret template variables in user data", () => {
    const email = renderEmailTemplate(layout, { ...emailTemplateDefinitions["verify-email"].content, subject: "Hello {{name}}" }, {
      name: "{{appName}}", url: "https://app.example.test/settings",
    });
    expect(email.subject).toBe("Hello {{appName}}");
  });

  it("removes subject header control characters from substituted data", () => {
    const email = renderEmailTemplate(layout, { ...emailTemplateDefinitions["verify-email"].content, subject: "Hello {{name}}" }, {
      name: "Example\r\nBcc: other@example.test", url: "https://app.example.test/settings",
    });
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  it.each(["{{unknown}}", "{{appName", "<script>bad</script>", "{{url}}"])("rejects unsafe template text: %s", (description) => {
    expect(emailTemplateContentSchema.safeParse({ ...emailTemplateDefinitions["verify-email"].content, description }).success).toBe(false);
  });

  it.each(["javascript:alert(1)", "data:image/svg+xml,bad", "http://app.example.test/logo.png"])("rejects unsafe logo URL: %s", (logoUrl) => {
    expect(emailLayoutSchema.safeParse({ ...layout, logoUrl }).success).toBe(false);
  });

  it("does not allow custom action URLs or arbitrary HTML fields", () => {
    expect(emailTemplateContentSchema.safeParse({
      ...emailTemplateDefinitions["verify-email"].content, url: "https://other.example.test",
    }).success).toBe(false);
    expect(() => renderEmailTemplate(layout, emailTemplateDefinitions["verify-email"].content, { url: "javascript:alert(1)" })).toThrow("Invalid email action URL");
  });

  it("hides authentication URLs in both HTML and text log previews", () => {
    const content = '<a href="https://api.example.test/auth/verify-email?token=secret&amp;callbackURL=%2F">Verify</a> https://app.example.test/invitations/private-id token=another-secret';
    const preview = redactEmailPreview(content);
    expect(preview).not.toContain("secret");
    expect(preview).not.toContain("private-id");
    expect(preview).toContain("[link hidden]");
    expect(preview).toContain("token=[redacted]");
  });
});
