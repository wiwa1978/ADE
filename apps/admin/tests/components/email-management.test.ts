import { createElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailTemplateCatalog } from "@platform/contracts";
import { EmailFrame, EmailManagement } from "@/components/layout/backend/admin/emails/email-management";
import { apiRequest } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({ apiRequest: vi.fn() }));
vi.mock("@platform/frontend-shared/date-time", () => ({ useDateTime: () => ({ formatDateTime: (value: string) => value }) }));
vi.mock("@platform/frontend-shared/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/tabs", () => {
  const component = (tag: string) => ({ children, ...props }: { children?: ReactNode }) => createElement(tag, props, children);
  return { Tabs: component("section"), TabsContent: component("section"), TabsList: component("div"), TabsTrigger: component("button") };
});
vi.mock("@/components/ui/dialog", () => {
  const component = ({ children }: { children?: ReactNode }) => createElement("div", {}, children);
  return { Dialog: component, DialogContent: component, DialogDescription: component, DialogHeader: component, DialogTitle: component };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = vi.mocked(apiRequest);
const catalog: EmailTemplateCatalog = {
  layout: { content: { appName: "Notes", logoUrl: "", footer: "Notes footer", accentColor: "#111827" }, revision: 0, updatedAt: null },
  templates: [{
    key: "verify-email", label: "Verify email", revision: 0, updatedAt: null,
    content: { subject: "Verify your email", title: "Verify your email", description: "Welcome to {{appName}}", actionLabel: "Verify your email" },
  }],
};
const preview = { subject: "Verify your email", html: "<html><head></head><body>Sample email</body></html>", text: "Sample email" };
let renderer: ReactTestRenderer | undefined;
const text = (node: ReactTestInstance): string => node.children.map((child) => typeof child === "string" ? child : text(child)).join("");
const button = (label: string) => renderer!.root.findAllByType("button").find((node) => text(node) === label)!;
const field = (id: string) => renderer!.root.findAllByType("input").find((node) => node.props.id === id)!;
async function change(id: string, value: string) { await act(async () => { field(id).props.onChange({ target: { value } }); }); }
async function click(label: string) { await act(async () => { await button(label).props.onClick(); }); }
async function render() { await act(async () => { renderer = create(createElement(EmailManagement)); }); }

describe("email management", () => {
  beforeEach(() => {
    api.mockImplementation(async (path, init) => {
      if (path === "/admin/emails/templates") return { success: true, data: catalog };
      if (path.endsWith("/preview")) return { success: true, data: preview };
      if (path === "/admin/emails/layout" && init?.method === "PUT") return { success: true, data: { ...catalog, layout: { ...catalog.layout, revision: 1, content: JSON.parse(String(init.body)).content } } };
      if (init?.method === "PUT") return { success: true, data: { ...catalog, templates: [{ ...catalog.templates[0], revision: 1, content: JSON.parse(String(init.body)).content }] } };
      if (path.endsWith("/test")) return { success: true, data: { id: "test-email" } };
      return { success: true, data: { emails: [], total: 0 } };
    });
  });
  afterEach(async () => { if (renderer) await act(async () => { renderer!.unmount(); }); renderer = undefined; });

  it("previews drafts, requires a secret, saves revisions and prevents testing unsaved content", async () => {
    await render();
    expect(renderer!.root.findAllByType("div").some((node) => node.props.className === "grid w-full grid-cols-3")).toBe(true);
    expect(renderer!.root.findAllByType("iframe")).toHaveLength(1);
    expect(button("Save template").props.disabled).toBe(true);
    await change("email-subject", "New subject");
    await change("template-secret", "confirmed-secret");
    expect(button("Send saved template to my email").props.disabled).toBe(true);
    await click("Preview draft");
    expect(api).toHaveBeenCalledWith("/admin/emails/templates/verify-email/preview", expect.objectContaining({ body: expect.stringContaining("New subject") }));
    await click("Save template");
    expect(api).toHaveBeenCalledWith("/admin/emails/templates/verify-email", expect.objectContaining({ method: "PUT", body: expect.stringContaining('"revision":0') }));
    expect(field("email-subject").props.value).toBe("New subject");
    expect(field("template-secret").props.value).toBe("");
    expect(button("Save template").props.disabled).toBe(true);
    await change("template-secret", "confirmed-secret");
    await click("Send saved template to my email");
    expect(api).toHaveBeenCalledWith("/admin/emails/templates/verify-email/test", expect.objectContaining({ body: '{"secret":"confirmed-secret"}' }));
    expect(field("template-secret").props.value).toBe("");
  });

  it("surfaces failed saves and keeps edits recoverable", async () => {
    await render();
    await change("email-subject", "Unpublished subject");
    await change("template-secret", "secret");
    api.mockRejectedValueOnce(new Error("Template changed. Reload before saving."));
    await click("Save template");
    expect(text(renderer!.root.findByProps({ role: "alert" }))).toContain("Template changed");
    expect(field("email-subject").props.value).toBe("Unpublished subject");
    expect(button("Save template").props.disabled).toBe(false);
  });

  it("shows initial load failures instead of claiming an empty template catalog", async () => {
    api.mockImplementation(async (path) => {
      if (path === "/admin/emails/templates") throw new Error("Service unavailable");
      return { success: true, data: { emails: [], total: 0 } };
    });
    await render();
    expect(text(renderer!.root.findByProps({ role: "alert" }))).toContain("Service unavailable");
    expect(text(renderer!.root)).toContain("Templates are unavailable.");
  });

  it("previews and saves the shared layout without changing template content", async () => {
    await render();
    await change("layout-appName", "Custom App");
    await change("layout-secret", "confirmed-secret");
    await click("Preview layout");
    expect(api).toHaveBeenCalledWith("/admin/emails/templates/verify-email/preview", expect.objectContaining({ body: expect.stringContaining('"appName":"Custom App"') }));
    await click("Save shared layout");
    expect(api).toHaveBeenCalledWith("/admin/emails/layout", expect.objectContaining({ method: "PUT", body: expect.stringContaining('"revision":0') }));
    expect(field("layout-appName").props.value).toBe("Custom App");
    expect(field("layout-secret").props.value).toBe("");
    expect(field("email-subject").props.value).toBe("Verify your email");
  });

  it("filters and pages mail logs and previews redacted delivery snapshots", async () => {
    const implementation = api.getMockImplementation()!;
    api.mockImplementation(async (path, init) => {
      if (path.startsWith("/admin/operations/email-deliveries")) return { success: true, data: {
        total: 21, emails: [{ id: "delivery-id", to: "recipient@example.test", subject: "Snapshot", status: "sent", attempts: 1, sentAt: "2026-10-23T12:00:00Z", createdAt: "2026-10-23T11:00:00Z" }],
      } };
      if (path === "/admin/emails/deliveries/delivery-id") return { success: true, data: { ...preview, text: "[link hidden]" } };
      return implementation(path, init);
    });
    await render();
    await act(async () => {
      renderer!.root.findAllByType("input").find((node) => node.props["aria-label"] === "Search recipient or subject")!.props.onChange({ target: { value: "recipient@example.test" } });
      renderer!.root.findByType("select").props.onChange({ target: { value: "sent" } });
    });
    await act(async () => { renderer!.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() }); });
    expect(api).toHaveBeenCalledWith("/admin/operations/email-deliveries?limit=20&offset=0&text=recipient%40example.test&status=sent", undefined);
    await click("Next");
    expect(api).toHaveBeenCalledWith("/admin/operations/email-deliveries?limit=20&offset=20&text=recipient%40example.test&status=sent", undefined);
    expect(button("Next").props.disabled).toBe(true);
    await click("Preview");
    expect(api).toHaveBeenCalledWith("/admin/emails/deliveries/delivery-id", undefined);
    expect(renderer!.root.findAllByType("iframe").some((frame) => frame.props.srcDoc.includes("img-src 'none'"))).toBe(true);
    expect(text(renderer!.root)).toContain("[link hidden]");
  });

  it("isolates delivery snapshots and blocks remote content", () => {
    const html = renderToStaticMarkup(createElement(EmailFrame, { preview, remoteImages: false }));
    expect(html).toContain('sandbox=""');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain("img-src &#x27;none&#x27;");
    expect(html).toContain("default-src &#x27;none&#x27;");
  });
});
