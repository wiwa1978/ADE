"use client";

import { errorContent } from "@platform/frontend-shared/errors";
import * as React from "react";
import { useDateTime } from "@platform/frontend-shared/date-time";
import { Activity, ArrowRight, CheckCircle2, CircleAlert, Clock3, Inbox, LogIn, Mail, RefreshCcw } from "lucide-react";
import { toast } from "@platform/frontend-shared/toast";

import {
  adminSecretOnlySchema,
  type AdminBackgroundEvent,
  type AdminBackgroundEventsList,
  type AdminBackgroundEventStatus,
  type AdminEmailDeliveriesList,
  type AdminEmailDelivery,
  type AdminEmailDeliveryStatus,
  type AdminOperationalActivityStats,
  type AdminOperationalEvent,
  type AdminOperationalEventsList,
  type OperationalEventOutcome,
  type AdminOperationsStats,
  type AdminBillingReconciliation,
} from "@platform/contracts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FormMessage as ValidationMessage } from "@/components/ui/form-message";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Link, useRouter } from "@/i18n/navigation";
import { redriveBackgroundEventApi } from "@/lib/api/admin";
import { BillingReconciliationPanel } from "@/components/layout/backend/admin/billing/billing-reconciliation-panel";
import type { OperationsFilters } from "@/app/[locale]/(backend)/(admin)/admin/operations/page";
import { JobOperations, type JobOverview, type JobFilters } from "./job-operations";

type OperationsMonitorProps = {
  stats: AdminOperationsStats | null;
  events: AdminBackgroundEventsList | null;
  emails: AdminEmailDeliveriesList | null;
  activityStats: AdminOperationalActivityStats | null;
  activityEvents: AdminOperationalEventsList | null;
  reconciliation: AdminBillingReconciliation | null;
  driftStatus: "open" | "acknowledged" | "resolved";
  filters: OperationsFilters;
  limit: number;
  jobOverview: JobOverview | null;
  jobFilters: JobFilters;
  initialTab?: string;
};

const EMPTY_FILTERS: OperationsFilters = {
  eventName: "",
  eventStatus: "",
  emailText: "",
  emailStatus: "",
  activitySearch: "",
  activityCategory: "",
  activityOutcome: "",
};

function statusVariant(status: AdminBackgroundEventStatus | AdminEmailDeliveryStatus | OperationalEventOutcome) {
  if (status === "failed" || status === "failure") return "destructive";
  if (status === "published" || status === "sent" || status === "success") return "default";
  return "secondary";
}

function jsonPreview(value: unknown) {
  return JSON.stringify(value ?? null, null, 2);
}
function activitySummary(event: AdminOperationalEvent) {
  if (event.errorMessage) return event.errorMessage;
  const activities = event.metadata?.activities;
  const wellness = event.metadata?.wellness;
  const calendarEvents = event.metadata?.events;
  if (typeof activities === "number") {
    return `${activities} activities · ${typeof wellness === "number" ? wellness : 0} wellness days · ${typeof calendarEvents === "number" ? calendarEvents : 0} calendar events`;
  }
  if (event.durationMs !== null) return `${event.durationMs.toLocaleString()} ms`;
  if (event.targetId) return `${event.targetType ?? "target"}: ${event.targetId}`;
  return "-";
}


export function OperationsMonitor({ activityEvents, activityStats, stats, events, emails, reconciliation, driftStatus, filters: activeFilters, limit, jobOverview, jobFilters, initialTab = "overview" }: OperationsMonitorProps) {
  const router = useRouter();
  const { formatDateTime: formatDate } = useDateTime();
  const activeTab = initialTab;
  const [filters, setFilters] = React.useState<OperationsFilters>({ ...EMPTY_FILTERS, ...activeFilters });
  const [selectedEvent, setSelectedEvent] = React.useState<AdminBackgroundEvent | null>(null);
  const [selectedEmail, setSelectedEmail] = React.useState<AdminEmailDelivery | null>(null);
  const [selectedActivity, setSelectedActivity] = React.useState<AdminOperationalEvent | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [redriveEvent, setRedriveEvent] = React.useState<AdminBackgroundEvent | null>(null);
  const [adminSecret, setAdminSecret] = React.useState("");
  const [redriving, setRedriving] = React.useState(false);
  const [redriveError, setRedriveError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const interval = window.setInterval(() => router.refresh(), 30_000);
    return () => window.clearInterval(interval);
  }, [router]);

  function refresh() {
    setRefreshing(true);
    router.refresh();
    window.setTimeout(() => setRefreshing(false), 500);
  }

  function set(key: keyof OperationsFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function buildQuery(nextFilters: OperationsFilters) {
    const query: Record<string, string> = { limit: String(limit), tab: activeTab, driftStatus };
    if (jobFilters.jobKey) query.jobKey = jobFilters.jobKey;
    if (jobFilters.jobStatus) query.jobStatus = jobFilters.jobStatus;
    if (jobFilters.jobOffset) query.jobOffset = String(jobFilters.jobOffset);
    if (nextFilters.eventName) query.eventName = nextFilters.eventName;
    if (nextFilters.eventStatus) query.eventStatus = nextFilters.eventStatus;
    if (nextFilters.emailText) query.emailText = nextFilters.emailText;
    if (nextFilters.emailStatus) query.emailStatus = nextFilters.emailStatus;
    if (nextFilters.activitySearch) query.activitySearch = nextFilters.activitySearch;
    if (nextFilters.activityCategory) query.activityCategory = nextFilters.activityCategory;
    if (nextFilters.activityOutcome) query.activityOutcome = nextFilters.activityOutcome;
    return query;
  }

  function applyFilters() {
    router.push({ pathname: "/admin/operations", query: buildQuery(filters) });
  }

  function clearFilters(keys: (keyof OperationsFilters)[]) {
    const next = { ...filters };
    for (const key of keys) next[key] = "";
    setFilters(next);
    router.push({ pathname: "/admin/operations", query: buildQuery(next) });
  }

  async function redrive() {
    if (!redriveEvent) return;
    const parsed = adminSecretOnlySchema.safeParse({ secret: adminSecret });
    if (!parsed.success) { setRedriveError("Enter the admin secret."); return; }
    setRedriveError(null);
    setRedriving(true);
    try {
      const result = await redriveBackgroundEventApi(redriveEvent.id, parsed.data.secret);
      if (!result.success) throw new Error(result.error || "Failed to redrive background event");
      toast.success("Background event was dispatched to the job queue.");
      setRedriveEvent(null);
      setAdminSecret("");
      router.refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to redrive background event";
      setRedriveError(message);
      toast.error(message);
    } finally { setRedriving(false); }
  }

  return (
    <>
      <div className="space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Operations</h1>
              <p className="mt-1 text-sm text-muted-foreground">System health, background execution and operational records.</p>
            </div>
            <div className="flex items-center gap-3"><span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock3 className="size-3.5" aria-hidden="true" />Updates every 30s</span><Button type="button" variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <RefreshCcw className={`mr-2 h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </Button></div>
          </div>

        <Tabs value={activeTab} onValueChange={(tab) => router.push({ pathname: "/admin/operations", query: { ...buildQuery(filters), tab } })}>
          <TabsList className="h-auto w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="job-runs">Work items</TabsTrigger>
            <TabsTrigger value="jobs">Schedules</TabsTrigger>
            <span aria-hidden="true" className="mx-1 h-4 border-l" />
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="events">Event outbox</TabsTrigger>
            <TabsTrigger value="emails">Email log</TabsTrigger>
            <TabsTrigger value="drift">Billing drift</TabsTrigger>
          </TabsList>

          {(["overview", "jobs", "job-runs"] as const).map((tab) => <TabsContent key={tab} value={tab} className="mt-4 space-y-4">
            <JobOperations data={jobOverview} view={tab === "overview" ? "overview" : tab === "jobs" ? "definitions" : "runs"} filters={jobFilters} limit={limit} onFilter={(next) => {
              router.push({ pathname: "/admin/operations", query: {
                ...buildQuery(filters), tab: "job-runs", jobKey: next.jobKey, jobStatus: next.jobStatus, jobOffset: String(next.jobOffset),
              } });
            }} />
            {tab === "overview" && activityStats && <div className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 xl:grid-cols-3">
              <MetricCard title="Successful logins" value={activityStats.successfulLogins} description={`Last ${activityStats.windowHours} hours`} icon={LogIn} tone="text-emerald-600 dark:text-emerald-400" />
              {activityStats.metrics.map((metric) => <MetricCard key={metric.key} title={metric.label} value={metric.value} description={metric.description} icon={Activity} tone="text-sky-600 dark:text-sky-400" />)}
              <MetricCard title="Failures" value={activityStats.failures} description="Needs attention" icon={CircleAlert} tone="text-destructive" />
              <MetricCard title="User events" value={activityStats.events} description="All tracked activity" icon={CheckCircle2} tone="text-muted-foreground" />
            </div>}
            {tab === "overview" && (stats ? <Card>
              <CardHeader><CardTitle>Dispatch and delivery</CardTitle><CardDescription>Business records, separate from job execution above: outbox events dispatch work; the email log records delivery outcomes.</CardDescription></CardHeader>
              <CardContent><div className="overflow-x-auto"><Table aria-label="Dispatch and delivery">
                <TableHeader><TableRow><TableHead>Record type</TableHead><TableHead className="text-right">Pending</TableHead><TableHead className="text-right">In progress</TableHead><TableHead className="text-right">Completed</TableHead><TableHead className="text-right">Failed</TableHead><TableHead /></TableRow></TableHeader>
                <TableBody>{[
                  { tab: "events", label: "Event outbox", Icon: Inbox, pending: stats.events.pending, active: stats.events.publishing, completed: stats.events.published, failed: stats.events.failed },
                  { tab: "emails", label: "Email log", Icon: Mail, pending: stats.emails.pending, active: stats.emails.sending, completed: stats.emails.sent, failed: stats.emails.failed },
                ].map((row) => <TableRow key={row.tab}>
                  <TableCell><span className="flex items-center gap-2 font-medium"><row.Icon className="size-4 text-muted-foreground" aria-hidden="true" />{row.label}</span></TableCell>
                  <TableCell className="text-right tabular-nums">{row.pending}</TableCell><TableCell className="text-right tabular-nums">{row.active}</TableCell><TableCell className="text-right tabular-nums">{row.completed}</TableCell>
                  <TableCell className="text-right">{row.failed ? <Badge variant="destructive">{row.failed}</Badge> : <span className="text-muted-foreground/50">-</span>}</TableCell>
                  <TableCell className="text-right"><Button size="sm" variant="ghost" aria-label={`View ${row.label} records`} onClick={() => router.push({ pathname: "/admin/operations", query: { ...buildQuery(filters), tab: row.tab } })}><ArrowRight className="size-4" aria-hidden="true" /></Button></TableCell>
                </TableRow>)}</TableBody>
              </Table></div></CardContent>
            </Card> : <UnavailableSection name="Dispatch and delivery" />)}
          </TabsContent>)}

          <TabsContent value="activity" className="mt-4 space-y-4">
            {activityStats ? <div className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-2 xl:grid-cols-3">
              <MetricCard title="Successful logins" value={activityStats.successfulLogins} description={`Last ${activityStats.windowHours} hours`} icon={LogIn} tone="text-emerald-600 dark:text-emerald-400" />
              {activityStats.metrics.map((metric) => <MetricCard key={metric.key} title={metric.label} value={metric.value} description={metric.description} icon={Activity} tone="text-sky-600 dark:text-sky-400" />)}
              <MetricCard title="Failures" value={activityStats.failures} description="Needs attention" icon={CircleAlert} tone="text-destructive" />
              <MetricCard title="User events" value={activityStats.events} description="All tracked activity" icon={CheckCircle2} tone="text-muted-foreground" />
            </div> : <UnavailableSection name="Activity statistics" />}
            {activityEvents ? <Card>
              <CardHeader>
                <CardTitle>Activity log</CardTitle>
                <CardDescription>Who did what, and whether it succeeded. Showing {activityEvents.events.length} of {activityEvents.total} events.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <FilterBar onApply={applyFilters} onClear={() => clearFilters(["activitySearch", "activityCategory", "activityOutcome"])}>
                  <Input className="sm:w-72" aria-label="Search activity" placeholder="User, event, target, or error" value={filters.activitySearch} onChange={(event) => set("activitySearch", event.target.value)} />
                  <StatusSelect placeholder="Category" value={filters.activityCategory} values={["authentication", "integration", "synchronization"]} onChange={(value) => set("activityCategory", value)} />
                  <StatusSelect placeholder="Outcome" value={filters.activityOutcome} values={["started", "success", "failure"]} onChange={(value) => set("activityOutcome", value)} />
                </FilterBar>
                <div className="overflow-x-auto"><Table>
                <TableHeader><TableRow><TableHead>Time</TableHead><TableHead>User</TableHead><TableHead>Category</TableHead><TableHead>Event</TableHead><TableHead>Outcome</TableHead><TableHead>Source</TableHead><TableHead>Details</TableHead><TableHead className="text-right">Inspect</TableHead></TableRow></TableHeader>
                <TableBody>
                  {activityEvents.events.length === 0 ? <EmptyRow colSpan={8} message="No user activity matches the current filters." /> : activityEvents.events.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell className="whitespace-nowrap">{formatDate(event.createdAt)}</TableCell>
                      <TableCell className="max-w-56">
                        {event.userId ? <Link href={`/admin/users/${event.userId}`} className="font-medium hover:underline">{event.userName ?? event.userId}</Link> : <span className="text-muted-foreground">Unknown user</span>}
                        {event.userEmail ? <div className="truncate text-xs text-muted-foreground" title={event.userEmail}>{event.userEmail}</div> : null}
                      </TableCell>
                      <TableCell><Badge variant="outline">{event.category}</Badge></TableCell>
                      <TableCell className="font-mono text-xs">{event.action}</TableCell>
                      <TableCell><Badge variant={statusVariant(event.outcome)}>{event.outcome}</Badge></TableCell>
                      <TableCell>{event.source}</TableCell>
                      <TableCell className="max-w-80 truncate" title={activitySummary(event)}>{activitySummary(event)}</TableCell>
                      <TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => setSelectedActivity(event)}>View</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table></div></CardContent>
            </Card> : <UnavailableSection name="User activity" />}
          </TabsContent>

          <TabsContent value="events" className="mt-4">
            {events ? <Card>
              <CardHeader>
                <CardTitle>Event outbox</CardTitle>
                <CardDescription>Durable business events waiting to dispatch work, not execution history. Showing {events.events.length} of {events.total} records. {stats ? `${stats.events.failed} failed and ${stats.events.pending} pending.` : "Summary counts are unavailable."}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <FilterBar onApply={applyFilters} onClear={() => clearFilters(["eventName", "eventStatus"])}>
                  <Input className="sm:w-72" aria-label="Event name" placeholder="Event name" value={filters.eventName} onChange={(event) => set("eventName", event.target.value)} />
                  <StatusSelect placeholder="Publication status" value={filters.eventStatus} values={["pending", "publishing", "published", "failed"]} onChange={(value) => set("eventStatus", value)} />
                </FilterBar>
                <div className="overflow-x-auto"><Table>
                <TableHeader><TableRow><TableHead>Created</TableHead><TableHead>Event</TableHead><TableHead>Status</TableHead><TableHead>Attempts</TableHead><TableHead>Published</TableHead><TableHead>Error</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
                <TableBody>
                  {events.events.length === 0 ? <EmptyRow colSpan={7} message="No background events match the current filters." /> : events.events.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell>{formatDate(event.createdAt)}</TableCell>
                      <TableCell className="font-mono text-xs">{event.eventName}</TableCell>
                      <TableCell><Badge variant={statusVariant(event.status)}>{event.status}</Badge></TableCell>
                      <TableCell>{event.attempts}</TableCell>
                      <TableCell>{formatDate(event.publishedAt)}</TableCell>
                      <TableCell className="max-w-72 truncate" title={event.lastError ?? undefined}>{event.lastError ?? "-"}</TableCell>
                      <TableCell className="space-x-2 text-right">
                        <Button size="sm" variant="outline" onClick={() => setSelectedEvent(event)}>View</Button>
                        {(event.status === "failed" || event.status === "pending") && <Button size="sm" onClick={() => setRedriveEvent(event)}>Redrive</Button>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table></div></CardContent>
            </Card> : <UnavailableSection name="Outbox events" />}
          </TabsContent>

          <TabsContent value="emails" className="mt-4">
            {emails ? <Card>
              <CardHeader><CardTitle>Email delivery log</CardTitle><CardDescription>Delivery outcomes and provider attempts. For worker queue state and retries, use Work items. Showing {emails.emails.length} of {emails.total} records. {stats ? `${stats.emails.failed} failed and ${stats.emails.pending} pending.` : "Summary counts are unavailable."}</CardDescription></CardHeader>
              <CardContent className="space-y-4">
                <FilterBar onApply={applyFilters} onClear={() => clearFilters(["emailText", "emailStatus"])}>
                  <Input className="sm:w-72" aria-label="Search email deliveries" placeholder="Recipient or subject" value={filters.emailText} onChange={(event) => set("emailText", event.target.value)} />
                  <StatusSelect placeholder="Delivery status" value={filters.emailStatus} values={["pending", "sending", "sent", "failed"]} onChange={(value) => set("emailStatus", value)} />
                </FilterBar>
                <div className="overflow-x-auto"><Table>
                <TableHeader><TableRow><TableHead>Created</TableHead><TableHead>To</TableHead><TableHead>Subject</TableHead><TableHead>Status</TableHead><TableHead>Attempts</TableHead><TableHead>Last attempt</TableHead><TableHead>Error</TableHead><TableHead className="text-right">Details</TableHead></TableRow></TableHeader>
                <TableBody>
                  {emails.emails.length === 0 ? <EmptyRow colSpan={8} message="No email deliveries match the current filters." /> : emails.emails.map((email) => (
                    <TableRow key={email.id}>
                      <TableCell>{formatDate(email.createdAt)}</TableCell><TableCell className="max-w-56 truncate" title={email.to}>{email.to}</TableCell><TableCell className="max-w-72 truncate" title={email.subject}>{email.subject}</TableCell><TableCell><Badge variant={statusVariant(email.status)}>{email.status}</Badge></TableCell><TableCell>{email.attempts}</TableCell><TableCell>{formatDate(email.lastAttemptAt)}</TableCell><TableCell className="max-w-72 truncate" title={email.lastError ?? undefined}>{email.lastError ?? "-"}</TableCell><TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => setSelectedEmail(email)}>View</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table></div></CardContent>
            </Card> : <UnavailableSection name="Email deliveries" />}
          </TabsContent>

          <TabsContent value="drift" className="mt-4">
            <div className="mb-4 flex items-center gap-2">
              <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Issue status</Label>
              <StatusSelect
                placeholder="Issue status"
                value={driftStatus}
                values={["open", "acknowledged", "resolved"]}
                onChange={(value) => router.push({ pathname: "/admin/operations", query: { ...buildQuery(filters), driftStatus: value || "open" } })}
              />
            </div>
            {reconciliation ? <BillingReconciliationPanel reconciliation={reconciliation} status={driftStatus} /> : <UnavailableSection name="Billing drift" />}
          </TabsContent>
        </Tabs>
      </div>

      <DetailsDialog title="User activity details" description={selectedActivity?.action ?? ""} value={selectedActivity} onClose={() => setSelectedActivity(null)}
        fields={[["User", selectedActivity?.userName ?? selectedActivity?.userId ?? null], ["Email", selectedActivity?.userEmail ?? null], ["Outcome", selectedActivity?.outcome ?? null], ["Source", selectedActivity?.source ?? null], ["Time", formatDate(selectedActivity?.createdAt ?? null)], ["Details", selectedActivity ? activitySummary(selectedActivity) : null]]} />
      <DetailsDialog title="Background event details" description={selectedEvent?.eventName ?? ""} value={selectedEvent} onClose={() => setSelectedEvent(null)}
        fields={[["Status", selectedEvent?.status ?? null], ["Attempts", selectedEvent?.attempts ?? null], ["Created", formatDate(selectedEvent?.createdAt ?? null)], ["Published", formatDate(selectedEvent?.publishedAt ?? null)], ["Dispatch ID", selectedEvent?.dispatchId ?? null], ["Error", selectedEvent?.lastError ?? null]]} />
      <DetailsDialog title="Email delivery details" description={selectedEmail?.subject ?? ""} value={selectedEmail} onClose={() => setSelectedEmail(null)}
        fields={[["Recipient", selectedEmail?.to ?? null], ["Status", selectedEmail?.status ?? null], ["Attempts", selectedEmail?.attempts ?? null], ["Created", formatDate(selectedEmail?.createdAt ?? null)], ["Last attempt", formatDate(selectedEmail?.lastAttemptAt ?? null)], ["Error", selectedEmail?.lastError ?? null]]} />
      <Dialog open={!!redriveEvent} onOpenChange={(open) => { if (!open) { setRedriveEvent(null); setRedriveError(null); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Redrive background event</DialogTitle><DialogDescription>{redriveEvent?.eventName}</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="redrive-admin-secret">Admin secret</Label><Input aria-describedby={redriveError ? "redrive-admin-secret-error" : undefined} aria-invalid={Boolean(redriveError)} id="redrive-admin-secret" maxLength={255} type="password" value={adminSecret} onChange={(event) => { setAdminSecret(event.target.value); setRedriveError(null); }} /><ValidationMessage id="redrive-admin-secret-error">{redriveError}</ValidationMessage></div>
          <DialogFooter><Button variant="outline" onClick={() => setRedriveEvent(null)}>Cancel</Button><Button disabled={redriving} onClick={redrive}>{redriving ? "Submitting…" : "Redrive"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function UnavailableSection({ name }: { name: string }) {
  return <div role="alert" className="rounded-md border border-destructive p-4">{errorContent(<>{name} could not be loaded. This section&apos;s state is unknown, not confirmed healthy. Refresh to retry.</>)}</div>;
}

function MetricCard({ title, value, description, icon: Icon, tone }: { title: string; value: number; description: string; icon: React.ElementType; tone: string }) {
  return <div className="flex items-start gap-3 bg-card p-4"><Icon className={`mt-1 size-4 shrink-0 ${tone}`} aria-hidden="true" /><div><p className="text-xs text-muted-foreground">{title}</p><p className="text-xl font-semibold tabular-nums">{value}</p><p className="text-xs text-muted-foreground">{description}</p></div></div>;
}

function FilterBar({ children, onApply, onClear }: { children: React.ReactNode; onApply: () => void; onClear: () => void }) {
  return <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); onApply(); }}>{children}<Button size="sm" type="submit">Apply</Button><Button size="sm" type="button" variant="ghost" onClick={onClear}>Clear</Button></form>;
}

function StatusSelect({ value, values, onChange, placeholder = "Status" }: { value: string; values: string[]; onChange: (value: string) => void; placeholder?: string }) {
  return <Select value={value || "all"} onValueChange={(nextValue) => onChange(nextValue === "all" ? "" : nextValue)}><SelectTrigger className="w-full sm:w-48" aria-label={placeholder}><SelectValue placeholder={placeholder} /></SelectTrigger><SelectContent><SelectItem value="all">All {placeholder.toLowerCase()} values</SelectItem>{values.map((status) => <SelectItem key={status} value={status}>{status}</SelectItem>)}</SelectContent></Select>;
}

function EmptyRow({ colSpan, message }: { colSpan: number; message: string }) {
  return <TableRow><TableCell colSpan={colSpan} className="py-10 text-center text-muted-foreground">{message}</TableCell></TableRow>;
}

function DetailsDialog({ title, description, value, fields, onClose }: { title: string; description: string; value: unknown | null; fields: [string, string | number | null][]; onClose: () => void }) {
  return <Dialog open={!!value} onOpenChange={(open) => !open && onClose()}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
    <dl className="grid grid-cols-2 gap-4 text-sm">{fields.map(([label, content]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words">{content ?? "-"}</dd></div>)}</dl>
    <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Technical details</summary><pre className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs">{jsonPreview(value)}</pre></details>
  </DialogContent></Dialog>;
}
