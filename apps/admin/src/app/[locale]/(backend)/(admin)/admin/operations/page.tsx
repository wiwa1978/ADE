import type { AdminBackgroundEventStatus, AdminEmailDeliveryStatus, OperationalEventCategory, OperationalEventOutcome } from "@platform/contracts";
import { adminJobRunStatusSchema } from "@platform/contracts";
import type { JobFilters } from "@/components/layout/backend/admin/operations/job-operations";

import { OperationsMonitor } from "@/components/layout/backend/admin/operations/operations-monitor";
import { Container } from "@/components/ui/container";
import {
  getAdminBackgroundEventsServer,
  getAdminEmailDeliveriesServer,
  getAdminOperationsStatsServer,
  getAdminOperationalActivityStatsServer,
  getAdminOperationalEventsServer,
  getAdminBillingReconciliationServer,
  getAdminJobsServer,
  getAdminJobRunsServer,
  getAdminJobQueueStatsServer,
} from "@/lib/api/admin.server";

export type OperationsFilters = {
  eventName: string;
  eventStatus: AdminBackgroundEventStatus | "";
  emailText: string;
  emailStatus: AdminEmailDeliveryStatus | "";
  activitySearch: string;
  activityCategory: OperationalEventCategory | "";
  activityOutcome: OperationalEventOutcome | "";
};

type AdminOperationsPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function eventStatus(value: string | undefined): AdminBackgroundEventStatus | undefined {
  return value === "pending" || value === "publishing" || value === "published" || value === "failed" ? value : undefined;
}

function emailStatus(value: string | undefined): AdminEmailDeliveryStatus | undefined {
  return value === "pending" || value === "sending" || value === "sent" || value === "failed" ? value : undefined;
}
function activityCategory(value: string | undefined): OperationalEventCategory | undefined {
  return value === "authentication" || value === "integration" || value === "synchronization" ? value : undefined;
}

function activityOutcome(value: string | undefined): OperationalEventOutcome | undefined {
  return value === "started" || value === "success" || value === "failure" ? value : undefined;
}

function reconciliationStatus(value: string | undefined): "open" | "acknowledged" | "resolved" | undefined {
  return value === "open" || value === "acknowledged" || value === "resolved" ? value : undefined;
}

async function loadSection<T>(section: string, request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    console.error(`admin.operations.${section}.load-failed`, error instanceof Error ? error.message : "Unknown error");
    return null;
  }
}

export default async function AdminOperationsPage({ searchParams }: AdminOperationsPageProps) {
  const params = (await searchParams) ?? {};
  const limit = Math.min(Math.max(Number(first(params.limit) ?? 50) || 50, 1), 100);
  const filters: OperationsFilters = {
    eventName: first(params.eventName) ?? "",
    eventStatus: eventStatus(first(params.eventStatus)) ?? "",
    emailText: first(params.emailText) ?? "",
    emailStatus: emailStatus(first(params.emailStatus)) ?? "",
    activitySearch: first(params.activitySearch) ?? "",
    activityCategory: activityCategory(first(params.activityCategory)) ?? "",
    activityOutcome: activityOutcome(first(params.activityOutcome)) ?? "",
  };
  const driftStatus = reconciliationStatus(first(params.driftStatus)) ?? "open";
  const parsedJobStatus = adminJobRunStatusSchema.safeParse(first(params.jobStatus));
  const jobFilters: JobFilters = {
    jobKey: first(params.jobKey) ?? "",
    jobStatus: parsedJobStatus.success ? parsedJobStatus.data : "",
    jobOffset: Math.min(1_000_000, Math.max(0, Math.floor(Number(first(params.jobOffset)) || 0))),
  };
  const initialTab = ["overview", "jobs", "job-runs", "activity", "events", "emails", "drift"].find((tab) => tab === first(params.tab)) ?? "overview";
  const [stats, events, emails, activityStats, activityEvents, reconciliation, jobOverview] = await Promise.all([
    loadSection("summary", getAdminOperationsStatsServer()),
    loadSection("outbox", getAdminBackgroundEventsServer({
      limit,
      eventName: filters.eventName || undefined,
      status: eventStatus(filters.eventStatus),
    })),
    loadSection("email", getAdminEmailDeliveriesServer({
      limit,
      text: filters.emailText || undefined,
      status: emailStatus(filters.emailStatus),
    })),
    loadSection("activity-stats", getAdminOperationalActivityStatsServer()),
    loadSection("activity", getAdminOperationalEventsServer({
      limit,
      search: filters.activitySearch || undefined,
      category: activityCategory(filters.activityCategory),
      outcome: activityOutcome(filters.activityOutcome),
    })),
    loadSection("billing-drift", getAdminBillingReconciliationServer({ limit, status: driftStatus })),
    loadSection("jobs", Promise.all([
      getAdminJobsServer(),
      getAdminJobRunsServer({ limit, offset: jobFilters.jobOffset, jobKey: jobFilters.jobKey || undefined, status: jobFilters.jobStatus || undefined }),
      getAdminJobQueueStatsServer(),
    ]).then(([jobs, runs, queueStats]) => ({ jobs, runs, stats: queueStats }))),
  ]);

  return (
    <Container size="wide" className="py-6">
      <OperationsMonitor key={JSON.stringify({ initialTab, filters })} activityEvents={activityEvents} activityStats={activityStats} stats={stats} events={events} emails={emails} reconciliation={reconciliation} driftStatus={driftStatus} filters={filters} limit={limit} jobOverview={jobOverview} jobFilters={jobFilters} initialTab={initialTab} />
    </Container>
  );
}
