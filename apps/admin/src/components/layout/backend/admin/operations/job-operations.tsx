"use client";

import { errorContent } from "@platform/frontend-shared/errors";
import * as React from "react";
import { useDateTime } from "@platform/frontend-shared/date-time";
import { Activity, ArrowRight, CheckCircle2, ChevronDown, CircleAlert, Clock3, Eye, Layers3, Play, Server, XCircle, Zap } from "lucide-react";
import { toast } from "@platform/frontend-shared/toast";
import { adminJobRunStatusSchema, adminRunJobSchema, type AdminJobRun, type AdminJobRunsList, type AdminJobRunStatus, type AdminJobsList, type AdminJobQueueStats } from "@platform/contracts";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { jobRunActionApi, runJobApi } from "@/lib/api/admin";
import { useRouter } from "@/i18n/navigation";

export type JobOverview = { jobs: AdminJobsList; runs: AdminJobRunsList; stats: AdminJobQueueStats };
export type JobFilters = { jobKey: string; jobStatus: AdminJobRunStatus | ""; jobOffset: number };
type Action = { type: "run"; jobKey: string } | { type: "redrive" | "cancel"; runId: string };
const WORKERS_PER_PAGE = 10;
const statusLabels: Record<AdminJobRunStatus, string> = {
  created: "Queued", retry: "Retry scheduled", active: "Running",
  completed: "Completed", cancelled: "Cancelled", failed: "Failed",
};

function variant(status: AdminJobRunStatus) {
  if (status === "failed") return "destructive";
  if (status === "completed") return "default";
  return "secondary";
}

function StateBadge({ run }: { run: AdminJobRun }) {
  const Icon = run.isDeadLetter || run.status === "failed" ? CircleAlert
    : run.status === "active" ? Activity : run.status === "completed" ? CheckCircle2
      : run.status === "cancelled" ? XCircle : Clock3;
  return <Badge variant={run.isDeadLetter ? "destructive" : variant(run.status)}
    className={!run.isDeadLetter && run.status === "active" ? "border-transparent bg-sky-500/10 text-sky-700 dark:text-sky-400"
      : !run.isDeadLetter && run.status === "completed" ? "border-transparent bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : undefined}>
    <Icon aria-hidden="true" />{run.isDeadLetter ? "Dead letter" : statusLabels[run.status]}
  </Badge>;
}

function QueueCount({ count, label, tone, onClick }: { count: number; label: string; tone: string; onClick: () => void }) {
  return count > 0 ? <button type="button" aria-label={`${label} (${count})`} onClick={onClick}
    className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md px-2 font-semibold tabular-nums transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${tone}`}>{count}</button>
    : <span className="px-2 text-muted-foreground/50" aria-label={`${label} (0)`}>-</span>;
}

function duration(run: AdminJobRun) {
  if (!run.startedAt) return "-";
  if (run.status !== "active" && !run.finishedAt) return "-";
  return `${Math.max(0, Math.round(((run.finishedAt ? new Date(run.finishedAt).getTime() : Date.now()) - new Date(run.startedAt).getTime()) / 1_000))}s`;
}

export function JobOperations({ data, view, filters, limit, onFilter }: {
  data: JobOverview | null;
  view: "overview" | "definitions" | "runs";
  filters: JobFilters;
  limit: number;
  onFilter: (filters: JobFilters) => void;
}) {
  const router = useRouter();
  const { formatDateTime: date } = useDateTime();
  const [selected, setSelected] = React.useState<AdminJobRun | null>(null);
  const [action, setAction] = React.useState<Action | null>(null);
  const [secret, setSecret] = React.useState("");
  const [payload, setPayload] = React.useState("{}");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [workerState, setWorkerState] = React.useState<"live" | "stopped" | "all">("live");
  const [workerPage, setWorkerPage] = React.useState(0);

  function openAction(next: Action) {
    setAction(next); setSecret(""); setPayload("{}"); setError(null);
  }

  async function submit() {
    if (!action) return;
    setBusy(true); setError(null);
    try {
      const input = adminRunJobSchema.parse({ secret, payload: action.type === "run" ? JSON.parse(payload) : {} });
      const result = action.type === "run"
        ? await runJobApi(action.jobKey, input.secret, input.payload)
        : await jobRunActionApi(action.runId, action.type, input.secret);
      if (!result.success) throw new Error(result.error ?? "Job action failed");
      toast.success(action.type === "cancel" ? "Queued run cancelled." : "Job run queued.");
      setAction(null); setSecret(""); router.refresh();
    } catch (cause) {
      const message = cause instanceof SyntaxError ? "Payload must be a JSON object." : cause instanceof Error ? cause.message : "Job action failed";
      setError(message); toast.error(message);
    } finally { setBusy(false); }
  }

  if (!data) return <div role="alert" className="rounded-md border border-destructive p-4">{errorContent(<>Job operations could not be loaded. Refresh to retry; queue state is unknown.</>)}</div>;
  const definitions = new Map(data.jobs.jobs.map((job) => [job.key, job]));
  const liveWorkers = data.stats.workers.filter((worker) => worker.live).length;
  const scheduledJobs = data.jobs.jobs.filter((job) => job.triggers.some((trigger) => trigger.type === "cron"));
  const filteredWorkers = data.stats.workers
    .filter((worker) => workerState === "all" || (workerState === "live" ? worker.live : !worker.live))
    .sort((a, b) => Date.parse(b.heartbeatAt) - Date.parse(a.heartbeatAt));
  const workerPages = Math.max(1, Math.ceil(filteredWorkers.length / WORKERS_PER_PAGE));
  const currentWorkerPage = Math.min(workerPage, workerPages - 1);
  const workerOffset = currentWorkerPage * WORKERS_PER_PAGE;
  const visibleWorkers = filteredWorkers.slice(workerOffset, workerOffset + WORKERS_PER_PAGE);

  return <div className="space-y-4">
    {view === "overview" && <>
    {!liveWorkers && <div role="alert" className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4">{errorContent(<><CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" /><p className="text-sm">No live pg-boss workers are reporting. Queued jobs and schedules may not progress. Check the worker process and database connectivity.</p></>)}</div>}
    {data.stats.deadLettered > 0 && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive p-4">{errorContent(<>
      <p>{data.stats.deadLettered} dead-lettered jobs await intervention. Inspect errors and business state before redriving.</p>
      <Button variant="outline" onClick={() => onFilter({ jobKey: "platform-dead-letter", jobStatus: "created", jobOffset: 0 })}>Inspect dead letters</Button>
    </>)}</div>}
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border xl:grid-cols-4">
      {([
        { label: "Waiting", value: data.stats.counts.created + data.stats.counts.retry, detail: `${data.stats.ready} ready now / ${data.stats.delayed} delayed`, Icon: Layers3, tone: "text-amber-600 dark:text-amber-400" },
        { label: "Running", value: data.stats.counts.active, detail: "Executing now", Icon: Activity, tone: "text-sky-600 dark:text-sky-400" },
        { label: "Dead letters", value: data.stats.deadLettered, detail: "Awaiting operator intervention", Icon: CircleAlert, tone: data.stats.deadLettered ? "text-destructive" : "text-muted-foreground" },
        { label: "Live workers", value: liveWorkers, detail: `${data.stats.workers.length} registered`, Icon: Server, tone: liveWorkers ? "text-emerald-600 dark:text-emerald-400" : "text-destructive" },
      ]).map(({ label, value, detail, Icon, tone }) => <div key={label} className="flex items-start gap-3 bg-card p-4">
        <Icon className={`mt-1 size-4 shrink-0 ${tone}`} aria-hidden="true" /><div><p className="text-xs text-muted-foreground">{label}</p><p className="text-2xl font-semibold tabular-nums">{value}</p><p className="text-xs text-muted-foreground">{detail}</p></div>
      </div>)}
    </div>
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b py-4"><CardTitle>Queue overview</CardTitle><CardDescription>Select a work type or a count to inspect its executions. Failed history is retained evidence, not necessarily outstanding work.</CardDescription><p className="text-xs text-muted-foreground sm:hidden">Scroll the table horizontally to compare states.</p></CardHeader>
      <CardContent className="p-0"><div className="overflow-x-auto"><Table aria-label="Work queue matrix">
        <TableHeader><TableRow><TableHead className="pl-4">Work type</TableHead><TableHead className="text-center">Queued</TableHead><TableHead className="text-center">Running</TableHead><TableHead className="text-center">Retrying</TableHead><TableHead className="text-center">Dead letters</TableHead><TableHead className="text-center">Failed history</TableHead><TableHead className="pr-4">Waiting backlog</TableHead></TableRow></TableHeader>
        <TableBody>{data.stats.queues.length === 0 ? <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No work queues registered.</TableCell></TableRow> : data.stats.queues.map((queue) => {
          const definition = definitions.get(queue.key);
          const name = definition?.name ?? queue.key;
          const scheduled = definition?.triggers.some((item) => item.type === "cron");
          const eventDriven = definition?.triggers.some((item) => item.type === "event");
          const trigger = scheduled && eventDriven ? "Scheduled + event-driven" : scheduled ? "Scheduled" : eventDriven ? "Event-driven" : "Manual";
          const Icon = scheduled ? Clock3 : eventDriven ? Zap : Play;
          const pending = queue.ready + queue.delayed;
          return <TableRow key={queue.key}>
            <TableCell className="pl-4"><button type="button" className="group flex items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-ring"
              aria-label={`View ${name} work items`} onClick={() => onFilter({ jobKey: queue.key, jobStatus: "", jobOffset: 0 })}>
              <span className="rounded-lg bg-muted p-2 text-muted-foreground"><Icon className="size-4" aria-hidden="true" /></span>
              <span className="min-w-0"><span className="block max-w-44 whitespace-normal font-medium group-hover:text-primary sm:max-w-xs">{name}</span><span className="text-xs text-muted-foreground" title={definition?.description}>{definition ? trigger : "Not registered"}</span></span>
              <ArrowRight className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
            </button></TableCell>
            {(["created", "active", "retry"] as const).map((status) => <TableCell key={status} className="text-center">
              <QueueCount count={queue.counts[status]} label={`${name}: ${statusLabels[status]}`}
                tone={status === "active" ? "text-sky-600 dark:text-sky-400" : status === "retry" ? "text-amber-600 dark:text-amber-400" : ""}
                onClick={() => onFilter({ jobKey: queue.key, jobStatus: status, jobOffset: 0 })} />
            </TableCell>)}
            <TableCell className="text-center">{queue.deadLettered ? <Badge variant="destructive">{queue.deadLettered}</Badge> : <span className="text-muted-foreground/50">-</span>}</TableCell>
            <TableCell className="text-center"><QueueCount count={queue.counts.failed} label={`${name}: Failed history`} tone="text-muted-foreground"
              onClick={() => onFilter({ jobKey: queue.key, jobStatus: "failed", jobOffset: 0 })} /></TableCell>
            <TableCell className="min-w-44 pr-4">{pending ? <div className="space-y-1.5">
              <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Backlog: ${queue.ready} ready now, ${queue.delayed} delayed`}>
                <span className="bg-sky-500" style={{ width: `${queue.ready / pending * 100}%` }} /><span className="bg-amber-400" style={{ width: `${queue.delayed / pending * 100}%` }} />
              </div><p className="text-xs text-muted-foreground">{queue.ready} ready / {queue.delayed} delayed</p>
              <p className="text-xs text-muted-foreground">Oldest due: {date(queue.oldestPendingAt)}</p>
            </div> : <span className="text-xs text-muted-foreground">No waiting work</span>}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table></div></CardContent>
    </Card>
    <details className="group rounded-xl border">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-sm font-medium"><Server className="size-4 text-muted-foreground" aria-hidden="true" />Worker diagnostics<ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" /></summary>
      <div className="space-y-4 border-t p-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Worker state">
          {(["live", "stopped", "all"] as const).map((state) => <Button key={state} size="sm"
            variant={workerState === state ? "secondary" : "outline"} aria-pressed={workerState === state}
            onClick={() => { setWorkerState(state); setWorkerPage(0); }}>
            {state === "live" ? `Live (${liveWorkers})` : state === "stopped" ? `Stopped (${data.stats.workers.length - liveWorkers})` : `All (${data.stats.workers.length})`}
          </Button>)}
        </div>
        <p className="text-xs text-muted-foreground">Live workers are shown by default. Stopped registrations are diagnostic history, not queued work. pg-boss automatically cleans up old registrations.</p>
        {filteredWorkers.length === 0 ? <p className="text-sm text-muted-foreground">
          {data.stats.workers.length === 0 ? "No registered worker heartbeat. The worker may be offline." : workerState === "live" ? "No live workers. Select Stopped or All to inspect history." : "No stopped worker registrations."}
        </p> : <div className="overflow-x-auto"><Table aria-label="Worker diagnostics">
        <TableHeader><TableRow><TableHead>Worker / host</TableHead><TableHead>State</TableHead><TableHead>Running</TableHead><TableHead>Assigned queues</TableHead><TableHead>Last heartbeat</TableHead></TableRow></TableHeader>
        <TableBody>{visibleWorkers.map((worker) => <TableRow key={worker.id}>
          <TableCell><p className="max-w-72 truncate font-mono text-xs" title={worker.name ?? worker.id}>{worker.name ?? worker.id}</p><p className="text-xs text-muted-foreground">{worker.host}</p></TableCell>
          <TableCell><Badge variant={worker.live ? "secondary" : "destructive"}>{worker.live ? "Live" : "Quiet / stopped"}</Badge></TableCell><TableCell>{worker.activeJobs}</TableCell>
          <TableCell><details><summary className="cursor-pointer text-sm">{worker.queues.length} queues</summary><ul className="mt-2 space-y-1 text-xs text-muted-foreground">{worker.queues.map((key) => <li key={key} title={key}>{definitions.get(key)?.name ?? key}</li>)}</ul></details></TableCell>
          <TableCell>{date(worker.heartbeatAt)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>}
        <nav aria-label="Worker diagnostics pagination" className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{filteredWorkers.length ? workerOffset + 1 : 0}-{Math.min(workerOffset + WORKERS_PER_PAGE, filteredWorkers.length)} of {filteredWorkers.length} workers</p>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={currentWorkerPage === 0} onClick={() => setWorkerPage(currentWorkerPage - 1)}>Previous</Button>
            <span className="text-xs text-muted-foreground">Page {currentWorkerPage + 1} of {workerPages}</span>
            <Button size="sm" variant="outline" disabled={currentWorkerPage + 1 >= workerPages} onClick={() => setWorkerPage(currentWorkerPage + 1)}>Next</Button>
          </div>
        </nav>
      </div>
    </details>
    </>}
    {view === "definitions" ? <Card>
      <CardHeader><CardTitle>Recurring schedules</CardTitle><CardDescription>Automatic jobs and their next execution. Event-driven and manual work is managed under Work items. Cron expressions include their time zone; due times use your local time.</CardDescription></CardHeader>
      <CardContent><div className="overflow-x-auto"><Table>
        <TableHeader><TableRow><TableHead>Job</TableHead><TableHead>Trigger / schedule</TableHead><TableHead>Next due</TableHead><TableHead>Last run</TableHead><TableHead>Last result</TableHead><TableHead>Actions</TableHead></TableRow></TableHeader>
        <TableBody>{scheduledJobs.length === 0 ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No recurring schedules registered.</TableCell></TableRow> : scheduledJobs.map((job) => <TableRow key={job.key}>
          <TableCell><div className="font-medium">{job.name}</div><div className="font-mono text-xs">{job.key}</div><div className="text-xs text-muted-foreground">{job.description}</div></TableCell>
          <TableCell>{job.triggers.filter((trigger) => trigger.type === "cron").map((trigger, index) => <div key={index} className="font-mono text-xs">{trigger.expression} ({trigger.timezone})</div>)}</TableCell>
          <TableCell>{date(job.nextDueAt)}</TableCell><TableCell>{date(job.lastRun?.startedAt ?? null)}</TableCell>
          <TableCell>{job.lastRun ? <StateBadge run={job.lastRun} /> : <span className="text-muted-foreground">Never run</span>}</TableCell>
          <TableCell className="space-x-2">
            <Button size="sm" variant="outline" onClick={() => onFilter({ jobKey: job.key, jobStatus: "", jobOffset: 0 })}>History</Button>
            <Button size="sm" onClick={() => openAction({ type: "run", jobKey: job.key })}>Run now</Button>
          </TableCell>
        </TableRow>)}</TableBody>
      </Table></div></CardContent>
    </Card> : view === "runs" ? <Card>
      <CardHeader><CardTitle>Individual work items</CardTitle><CardDescription>One row per execution. Delivery/export status belongs to the business record; the execution state shows what the worker is doing.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <Select value={filters.jobKey || "all"} onValueChange={(value) => onFilter({ ...filters, jobKey: value === "all" ? "" : value, jobOffset: 0 })}>
            <SelectTrigger className="w-72" aria-label="Filter work type"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">All work types</SelectItem><SelectItem value="platform-dead-letter">Dead-letter queue</SelectItem>{data.stats.queues.map((queue) => <SelectItem key={queue.key} value={queue.key}>{definitions.get(queue.key)?.name ?? queue.key}</SelectItem>)}</SelectContent>
          </Select>
          <Button variant="outline" disabled={!definitions.has(filters.jobKey)} title={definitions.has(filters.jobKey) ? "Queue a manual execution" : "Select a work type first"}
            onClick={() => openAction({ type: "run", jobKey: filters.jobKey })}><Play className="size-3.5" aria-hidden="true" />Run now</Button>
          <span className="self-center text-xs text-muted-foreground sm:ml-auto">{data.runs.runs.length} of {data.runs.total} matching items</span>
        </div>
        <div className="flex flex-wrap gap-2" aria-label="Work item state shortcuts">
          {(["", ...adminJobRunStatusSchema.options] as const).map((status) => <Button key={status} size="sm" variant={filters.jobStatus === status ? "secondary" : "ghost"} aria-pressed={filters.jobStatus === status}
            onClick={() => onFilter({ ...filters, jobStatus: status, jobOffset: 0 })}>{status ? statusLabels[status] : "All states"}</Button>)}
        </div>
        <div className="overflow-x-auto"><Table aria-label="Individual work items">
          <TableHeader><TableRow><TableHead>Work item / reference</TableHead><TableHead>Execution</TableHead><TableHead>Timing</TableHead><TableHead>Attempts</TableHead><TableHead>Error</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
          <TableBody>{data.runs.runs.length === 0 ? <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No work items match this type and state.</TableCell></TableRow> : data.runs.runs.map((run) => <TableRow key={run.id}>
            <TableCell className="min-w-64 whitespace-normal">
              <div className="font-medium">{run.workItem.label}</div>
              <div className="max-w-80 truncate text-sm" title={run.workItem.summary}>{run.workItem.summary}</div>
              {run.workItem.referenceId && <div className="max-w-80 truncate font-mono text-xs text-muted-foreground" title={run.workItem.referenceId}>Reference: {run.workItem.referenceId}</div>}
              {run.workItem.sourceStatus && <div className="text-xs text-muted-foreground">Source status: {run.workItem.sourceStatus}</div>}
              <div className="mt-1 max-w-80 truncate text-xs text-muted-foreground" title={run.id}>{run.triggerType} / Run: {run.id}</div>
            </TableCell>
            <TableCell><StateBadge run={run} /></TableCell>
            <TableCell className="whitespace-nowrap text-xs"><p>{run.status === "created" || run.status === "retry" ? `Due ${date(run.scheduledFor)}` : run.finishedAt ? `Finished ${date(run.finishedAt)}` : `Started ${date(run.startedAt)}`}</p>
              {run.startedAt && <p className="mt-1 text-muted-foreground">{duration(run)} duration</p>}</TableCell>
            <TableCell>{run.isDeadLetter ? `Source retries: ${run.sourceRetryCount ?? "-"}` : `${run.attempt}/${run.maxAttempts}`}</TableCell>
            <TableCell className="max-w-64 truncate" title={run.lastError ?? undefined}>{run.lastError ?? "-"}</TableCell>
            <TableCell className="space-x-1 whitespace-nowrap text-right">
              <Button size="sm" variant="ghost" onClick={() => setSelected(run)}><Eye className="size-3.5" aria-hidden="true" />Inspect</Button>
              {(run.isDeadLetter ? run.status === "created" : ["failed", "cancelled", "completed"].includes(run.status)) && <Button size="sm" onClick={() => openAction({ type: "redrive", runId: run.id })}>{!run.isDeadLetter && ["completed", "cancelled"].includes(run.status) ? "Rerun" : "Redrive"}</Button>}
              {["created", "retry"].includes(run.status) && <Button size="sm" variant="outline" onClick={() => openAction({ type: "cancel", runId: run.id })}>Cancel</Button>}
            </TableCell>
          </TableRow>)}</TableBody>
        </Table></div>
        <div className="flex items-center justify-between">
          <Button variant="outline" disabled={filters.jobOffset === 0} onClick={() => onFilter({ ...filters, jobOffset: Math.max(0, filters.jobOffset - limit) })}>Previous</Button>
          <span className="text-sm text-muted-foreground">Page {Math.floor(filters.jobOffset / limit) + 1}</span>
          <Button variant="outline" disabled={filters.jobOffset + limit >= data.runs.total} onClick={() => onFilter({ ...filters, jobOffset: filters.jobOffset + limit })}>Next</Button>
        </div>
      </CardContent>
    </Card> : null}
    <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>Work item details</DialogTitle><DialogDescription>{selected?.id}</DialogDescription></DialogHeader>
        {selected && <div className="space-y-4">
          <h3 className="font-semibold">{selected.workItem.label}</h3><p className="break-words text-sm">{selected.workItem.summary}</p>
          <p className="text-sm">Execution: {selected.isDeadLetter ? "Dead letter" : statusLabels[selected.status]}{selected.workItem.sourceStatus ? `; Source status: ${selected.workItem.sourceStatus}` : ""}</p>
          {selected.workItem.referenceId && <p className="break-all font-mono text-xs">Reference: {selected.workItem.referenceId}</p>}
          <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
            {([
              ["Created", date(selected.createdAt)], ["Due / retry", date(selected.scheduledFor)],
              ["Started", date(selected.startedAt)], ["Finished", date(selected.finishedAt)],
              ["Duration", duration(selected)], ["Last heartbeat", date(selected.heartbeatAt)],
              ["Attempts", selected.isDeadLetter ? `Source retries: ${selected.sourceRetryCount ?? "-"}` : `${selected.attempt}/${selected.maxAttempts}`],
              ["Queue", selected.jobKey],
            ]).map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 break-words">{value}</dd></div>)}
          </dl>
          {selected.lastError && <p className="rounded-lg bg-destructive/5 p-3 text-sm text-destructive">{errorContent(selected.lastError)}</p>}
        </div>}
        <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Technical details and payload</summary><pre className="mt-3 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-4 text-xs">{JSON.stringify(selected, null, 2)}</pre></details>
      </DialogContent>
    </Dialog>
    <Dialog open={action !== null} onOpenChange={(open) => { if (!open && !busy) { setAction(null); setSecret(""); } }}>
      <DialogContent><DialogHeader><DialogTitle>{action?.type === "cancel" ? "Cancel queued run" : action?.type === "redrive" ? "Redrive job run" : "Run job now"}</DialogTitle><DialogDescription>Confirm with the admin secret. Running jobs cannot be cancelled. Event handlers require the same payload fields as their source event.</DialogDescription></DialogHeader>
        {action?.type === "run" && <div className="space-y-2"><Label htmlFor="job-payload">JSON payload</Label><Input id="job-payload" value={payload} onChange={(event) => setPayload(event.target.value)} disabled={busy} /></div>}
        <div className="space-y-2"><Label htmlFor="job-secret">Admin secret</Label><Input id="job-secret" type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} disabled={busy} /></div>
        {error && <p role="alert" className="text-sm text-destructive">{errorContent(<>{error}</>)}</p>}
        <DialogFooter><Button disabled={busy || !secret.trim()} onClick={submit}>{busy ? "Submitting..." : "Confirm"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
