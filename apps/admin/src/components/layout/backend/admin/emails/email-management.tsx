"use client";

import * as React from "react";
import { apiRoutes } from "@platform/contracts/ts";
import {
  emailLayoutSchema, emailTemplateContentSchema,
  type EmailLayout, type EmailPreview, type EmailTemplateCatalog,
  type EmailTemplateRecord, type AdminEmailDeliveriesList,
} from "@platform/contracts";
import { useDateTime } from "@platform/frontend-shared/date-time";
import { toast } from "@platform/frontend-shared/toast";
import { apiRequest } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const result = await apiRequest<{ success: boolean; data: T; error?: string | { message?: string } }>(path, init);
  if (!result.success) throw new Error(typeof result.error === "string" ? result.error : result.error?.message ?? "Email request failed");
  return result.data;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Email request failed";
}

export function EmailFrame({ preview, remoteImages = true }: { preview: EmailPreview; remoteImages?: boolean }) {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${remoteImages ? "https: data:" : "'none'"}; base-uri 'none'; form-action 'none'">`;
  const html = /<head(?:\s[^>]*)?>/i.test(preview.html)
    ? preview.html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${policy}`)
    : `${policy}${preview.html}`;
  return <iframe title="Email preview" sandbox="" referrerPolicy="no-referrer" className="h-[650px] w-full rounded border bg-white" srcDoc={html} />;
}

export function EmailManagement() {
  const [catalog, setCatalog] = React.useState<EmailTemplateCatalog | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState("verify-email");

  React.useEffect(() => {
    let active = true;
    request<EmailTemplateCatalog>(apiRoutes.admin.emailTemplates).then(
      (data) => { if (active) setCatalog(data); },
      (failure: unknown) => { if (active) setError(message(failure)); },
    );
    return () => { active = false; };
  }, []);

  async function reload() {
    try {
      setCatalog(await request<EmailTemplateCatalog>(apiRoutes.admin.emailTemplates));
      setError(null);
    } catch (failure) { setError(message(failure)); }
  }

  return <div className="space-y-6">
    <div><h1 className="text-3xl font-bold">Email management</h1><p className="mt-2 text-muted-foreground">Manage shared branding, preview and edit templates, and inspect email delivery logs.</p><Button className="mt-3" variant="outline" onClick={() => void reload()}>Reload saved settings</Button></div>
    {error && <div role="alert" className="text-destructive">{error} <Button variant="outline" onClick={() => void reload()}>Reload</Button></div>}
    <Tabs defaultValue="templates">
      <TabsList className="grid w-full grid-cols-3"><TabsTrigger value="templates">Templates</TabsTrigger><TabsTrigger value="layout">Shared layout</TabsTrigger><TabsTrigger value="logs">Mail logs</TabsTrigger></TabsList>
      <TabsContent value="templates">
        {!catalog ? <p>{error ? "Templates are unavailable." : "Loading templates..."}</p> : <div className="grid items-start gap-6 lg:grid-cols-[240px_1fr]">
          <Card><CardHeader><CardTitle>Templates</CardTitle></CardHeader><CardContent className="space-y-2">{catalog.templates.map((template) =>
            <Button key={template.key} variant={selected === template.key ? "secondary" : "ghost"} className="w-full justify-start" onClick={() => setSelected(template.key)}>{template.label}</Button>,
          )}</CardContent></Card>
          {catalog.templates.filter((template) => template.key === selected).map((template) =>
            <TemplateEditor key={`${template.key}-${template.revision}-${catalog.layout.revision}`} template={template} layout={catalog.layout.content} onSaved={setCatalog} />,
          )}
        </div>}
      </TabsContent>
      <TabsContent value="layout">{catalog && <LayoutEditor key={catalog.layout.revision} catalog={catalog} onSaved={setCatalog} />}</TabsContent>
      <TabsContent value="logs"><EmailLogs /></TabsContent>
    </Tabs>
  </div>;
}

function TemplateEditor({ template, layout, onSaved }: { template: EmailTemplateRecord; layout: EmailLayout; onSaved: (catalog: EmailTemplateCatalog) => void }) {
  const [content, setContent] = React.useState(template.content);
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<EmailPreview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const dirty = JSON.stringify(content) !== JSON.stringify(template.content);

  React.useEffect(() => {
    let active = true;
    request<EmailPreview>(apiRoutes.admin.emailTemplatePreview(template.key), { method: "POST", body: JSON.stringify({ content: template.content }) }).then(
      (data) => { if (active) setPreview(data); },
      (failure: unknown) => { if (active) setError(message(failure)); },
    );
    return () => { active = false; };
  }, [template]);

  async function action(kind: "preview" | "save" | "test") {
    setError(null);
    if (!emailTemplateContentSchema.safeParse(content).success) { setError("Enter valid plain text using only the supported variables."); return; }
    setBusy(true);
    try {
      if (kind === "preview") setPreview(await request<EmailPreview>(apiRoutes.admin.emailTemplatePreview(template.key), { method: "POST", body: JSON.stringify({ content, layout }) }));
      if (kind === "save") {
        onSaved(await request<EmailTemplateCatalog>(apiRoutes.admin.emailTemplate(template.key), { method: "PUT", body: JSON.stringify({ content, revision: template.revision, secret }) }));
        setSecret("");
        toast.success("Email template saved.");
      }
      if (kind === "test") {
        await request(apiRoutes.admin.emailTemplateTest(template.key), { method: "POST", body: JSON.stringify({ secret }) });
        setSecret("");
        toast.success("Test email queued to your admin email address.");
      }
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  }

  return <div className="space-y-6">
    <Card><CardHeader><CardTitle>{template.label}</CardTitle><p className="text-sm text-muted-foreground">Revision {template.revision} · Plain text only. Variables: {"{{appName}}, {{name}}"}. Action URLs are managed by the application.</p></CardHeader>
      <CardContent className="space-y-4">
        {(["subject", "title", "description", "actionLabel"] as const).map((field) => <div key={field} className="space-y-2">
          <Label htmlFor={`email-${field}`}>{({ subject: "Subject", title: "Heading", description: "Body", actionLabel: "Button label" })[field]}</Label>
          {field === "description" ? <Textarea id={`email-${field}`} rows={5} value={content[field]} onChange={(e) => setContent({ ...content, [field]: e.target.value })} /> :
            <Input id={`email-${field}`} value={content[field]} onChange={(e) => setContent({ ...content, [field]: e.target.value })} />}
        </div>)}
        <Label htmlFor="template-secret">Admin action secret</Label><Input id="template-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void action("preview")}>Preview draft</Button>
          <Button disabled={busy || !secret || !dirty} onClick={() => void action("save")}>Save template</Button>
          <Button variant="outline" disabled={busy || !secret || dirty} onClick={() => void action("test")}>Send saved template to my email</Button>
        </div>
        <p className="text-sm text-muted-foreground">Changes affect future emails only. Test messages use sample data and contain no authentication tokens.</p>
      </CardContent>
    </Card>
    {preview && <Card><CardHeader><CardTitle>Email preview</CardTitle><p>{preview.subject}</p></CardHeader><CardContent><EmailFrame preview={preview} /><details className="mt-4"><summary>Plain text</summary><pre className="whitespace-pre-wrap text-sm">{preview.text}</pre></details></CardContent></Card>}
  </div>;
}

function LayoutEditor({ catalog, onSaved }: { catalog: EmailTemplateCatalog; onSaved: (catalog: EmailTemplateCatalog) => void }) {
  const [layout, setLayout] = React.useState(catalog.layout.content);
  const [secret, setSecret] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<EmailPreview | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function action(save: boolean) {
    const parsed = emailLayoutSchema.safeParse(layout);
    if (!parsed.success) { setError("Enter a name, footer, six-digit hex color and an optional HTTPS logo URL."); return; }
    setBusy(true); setError(null);
    try {
      if (save) {
        onSaved(await request<EmailTemplateCatalog>(apiRoutes.admin.emailLayout, { method: "PUT", body: JSON.stringify({ content: layout, revision: catalog.layout.revision, secret }) }));
        setSecret("");
        toast.success("Shared email layout saved.");
      } else {
        setPreview(await request<EmailPreview>(apiRoutes.admin.emailTemplatePreview("verify-email"), { method: "POST", body: JSON.stringify({ content: catalog.templates.find((template) => template.key === "verify-email")!.content, layout }) }));
      }
    } catch (failure) { setError(message(failure)); } finally { setBusy(false); }
  }
  return <div className="grid gap-6 lg:grid-cols-2"><Card><CardHeader><CardTitle>Shared header, logo and footer</CardTitle></CardHeader><CardContent className="space-y-4">
    {(["appName", "logoUrl", "accentColor", "footer"] as const).map((field) => <div key={field} className="space-y-2">
      <Label htmlFor={`layout-${field}`}>{({ appName: "Brand name", logoUrl: "Logo URL (HTTPS, optional)", accentColor: "Button color (#RRGGBB)", footer: "Footer" })[field]}</Label>
      <Input id={`layout-${field}`} value={layout[field]} onChange={(e) => setLayout({ ...layout, [field]: e.target.value })} />
    </div>)}
    <Label htmlFor="layout-secret">Admin action secret</Label><Input id="layout-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={() => void action(false)}>Preview layout</Button><Button disabled={busy || !secret} onClick={() => void action(true)}>Save shared layout</Button></div>
    <p className="text-sm text-muted-foreground">Used by every named template. Use a publicly accessible logo; email clients may block remote images.</p>
  </CardContent></Card>{preview && <EmailFrame preview={preview} />}</div>;
}

function EmailLogs() {
  const { formatDateTime } = useDateTime();
  const [data, setData] = React.useState<AdminEmailDeliveriesList | null>(null);
  const [search, setSearch] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [query, setQuery] = React.useState({ text: "", status: "", offset: 0, refresh: 0 });
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<EmailPreview | null>(null);
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ limit: "20", offset: String(query.offset), ...(query.text ? { text: query.text } : {}), ...(query.status ? { status: query.status } : {}) });
    request<AdminEmailDeliveriesList>(`/admin/operations/email-deliveries?${params}`).then(
      (result) => { if (active) { setData(result); setError(null); setLoading(false); } },
      (failure: unknown) => { if (active) { setError(message(failure)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [query]);
  function changeQuery(next: typeof query) { setLoading(true); setQuery(next); }
  async function showPreview(id: string) {
    try { setPreview(await request<EmailPreview>(apiRoutes.admin.emailDeliveryPreview(id))); } catch (failure) { toast.error(message(failure)); }
  }
  return <Card><CardHeader><CardTitle>Mail logs</CardTitle><p className="text-sm text-muted-foreground">Sent means accepted by the email provider, not confirmed inbox delivery. Links are hidden in log previews.</p></CardHeader><CardContent className="space-y-4">
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); changeQuery({ ...query, text: search, status, offset: 0 }); }}>
      <Input aria-label="Search recipient or subject" placeholder="Search recipient or subject" className="max-w-sm" value={search} onChange={(e) => setSearch(e.target.value)} />
      <select aria-label="Email status" className="rounded-md border bg-background px-3" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{["pending", "sending", "sent", "failed"].map((value) => <option key={value}>{value}</option>)}</select>
      <Button disabled={loading} type="submit">Filter</Button><Button disabled={loading} type="button" variant="outline" onClick={() => changeQuery({ ...query, refresh: query.refresh + 1 })}>Refresh</Button>
    </form>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {loading && <p role="status">Loading email logs...</p>}
    <Table><TableHeader><TableRow>{["Status", "Subject", "To", "Attempts", "Sent", "Created", ""].map((heading) => <TableHead key={heading}>{heading}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{data?.emails.map((email) => <TableRow key={email.id}>
        <TableCell><Badge variant={email.status === "failed" ? "destructive" : "secondary"}>{email.status}</Badge>{email.status === "failed" && <p className="mt-1 text-xs">See Operations for failure details.</p>}</TableCell>
        <TableCell>{email.subject}</TableCell><TableCell>{email.to}</TableCell><TableCell>{email.attempts}</TableCell>
        <TableCell>{email.sentAt ? formatDateTime(email.sentAt) : "-"}</TableCell><TableCell>{formatDateTime(email.createdAt)}</TableCell>
        <TableCell><Button variant="ghost" onClick={() => void showPreview(email.id)}>Preview</Button></TableCell>
      </TableRow>)}
      {!loading && data?.emails.length === 0 && <TableRow><TableCell colSpan={7}>No emails found.</TableCell></TableRow>}
      </TableBody></Table>
    <div className="flex items-center justify-between"><p>{data?.total ?? 0} emails · Page {query.offset / 20 + 1}</p><div className="flex gap-2">
      <Button variant="outline" disabled={loading || query.offset === 0} onClick={() => changeQuery({ ...query, offset: Math.max(0, query.offset - 20) })}>Previous</Button>
      <Button variant="outline" disabled={loading || !data || query.offset + 20 >= data.total} onClick={() => changeQuery({ ...query, offset: query.offset + 20 })}>Next</Button>
    </div></div>
    <Dialog open={!!preview} onOpenChange={(open) => { if (!open) setPreview(null); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl"><DialogHeader><DialogTitle>{preview?.subject}</DialogTitle><DialogDescription>Read-only preview. Authentication links are hidden.</DialogDescription></DialogHeader>{preview && <><EmailFrame preview={preview} remoteImages={false} /><details><summary>Plain text</summary><pre className="whitespace-pre-wrap text-sm">{preview.text}</pre></details></>}</DialogContent></Dialog>
  </CardContent></Card>;
}
