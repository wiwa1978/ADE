import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { JobOperations, type JobOverview } from "../../src/components/layout/backend/admin/operations/job-operations";

vi.mock("@/i18n/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/api/admin", () => ({ jobRunActionApi: vi.fn(), runJobApi: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const data: JobOverview = {
  jobs: { jobs: [{
    key: "platform-test", name: "Platform test", description: "Perform a test operation",
    triggers: [{ type: "cron", expression: "13 * * * *", timezone: "UTC" }],
    maxAttempts: 3, executionBackend: "pg-boss", nextDueAt: "2026-10-19T13:13:00Z", lastRun: null,
  }] },
  runs: { total: 1, runs: [{
    id: "11111111-1111-4111-8111-111111111111", jobKey: "platform-test", triggerType: "event",
    executionBackend: "pg-boss", status: "failed", attempt: 3, maxAttempts: 3,
    scheduledFor: "2026-10-19T12:00:00Z", startedAt: "2026-10-19T12:00:00Z", finishedAt: "2026-10-19T12:00:01Z",
    heartbeatAt: null, lastError: "Provider unavailable", payload: { recordId: "record" },
    resultSummary: null, correlationId: "event-id", sourceEventId: null, createdByUserId: null,
    createdAt: "2026-10-19T12:00:00Z", sourceJobKey: null, sourceRunId: null, sourceRetryCount: null, rootRunId: null, isDeadLetter: false,
    workItem: { label: "Platform test", referenceId: null, summary: "Perform a test operation", sourceStatus: null },
  }] },
  stats: {
    counts: { created: 2, active: 1, completed: 4, failed: 1, retry: 3, cancelled: 0 },
    oldestPendingAt: "2026-10-19T12:00:00Z", deadLettered: 1, ready: 2, delayed: 3, workers: [],
    queues: [{ key: "platform-test", counts: { created: 2, active: 1, completed: 4, failed: 1, retry: 3, cancelled: 0 }, ready: 2, delayed: 3, deadLettered: 1, oldestPendingAt: "2026-10-19T12:00:00Z" }],
  },
};
const filters = { jobKey: "", jobStatus: "" as const, jobOffset: 0 };

describe("job operations views", () => {
  it("renders scheduled definitions and run-now/history controls", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data, view: "definitions", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain("Platform test");
    expect(html).toContain("13 * * * *");
    expect(html).toContain("Run now");
    expect(html).toContain("History");
    expect(html).not.toContain("Live workers");
    expect(html).not.toContain("Queue overview");
    expect(html).not.toContain("Worker diagnostics");
  });
  it("renders dead letters, errors, inspect/redrive and paging", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data, view: "runs", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain("Failed");
    expect(html).toContain("Provider unavailable");
    expect(html).toContain("3/3");
    expect(html).toContain("Inspect");
    expect(html).toContain("Redrive");
    expect(html).toContain("Previous");
    expect(html).toContain("Next");
  });
  it("shows individual deliveries and exports with business context, separate from their execution state", () => {
    const items: JobOverview = { ...data, runs: { total: 2, runs: [
      { ...data.runs.runs[0], status: "retry", workItem: {
        label: "Email delivery", referenceId: "delivery-reference", summary: "Welcome - recipient@example.test", sourceStatus: "pending",
      } },
      { ...data.runs.runs[0], id: "33333333-3333-4333-8333-333333333333", status: "active", workItem: {
        label: "Privacy export", referenceId: "export-reference", summary: "User user-reference", sourceStatus: "pending",
      } },
    ] } };
    const html = renderToStaticMarkup(createElement(JobOperations, { data: items, view: "runs", filters, limit: 50, onFilter: vi.fn() }));
    for (const text of ["Individual work items", "Email delivery", "Welcome - recipient@example.test", "delivery-reference",
      "Privacy export", "export-reference", "User user-reference", "Source status: pending", "Retry scheduled", "Running",
      "33333333-3333-4333-8333-333333333333"]) expect(html).toContain(text);
  });
  it("uses one compact matrix with state-specific count links instead of repeated queue cards", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data, view: "overview", filters, limit: 50, onFilter: vi.fn() }));
    for (const text of ['aria-label="Work queue matrix"', 'aria-label="View Platform test work items"', "Platform test: Queued (2)",
      "Platform test: Running (1)", "Platform test: Retry scheduled (3)", "Platform test: Failed history (1)",
      "Backlog: 2 ready now, 3 delayed"]) expect(html).toContain(text);
    expect(html).not.toContain("Inspect queue");
    expect(html).not.toContain("Individual work items");
    expect(html.match(/aria-label="Work queue matrix"/g)).toHaveLength(1);
  });
  it("keeps work inspection free of duplicated summaries, worker tables, queue matrices and status dropdowns", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data, view: "runs", filters, limit: 50, onFilter: vi.fn() }));
    for (const text of ["Queue overview", "Live workers", "Worker diagnostics", "Waiting backlog", "Filter run status"]) expect(html).not.toContain(text);
    expect(html).toContain("Individual work items");
    expect(html).toContain("Run now");
    expect(html).toContain("All states");
  });
  it("shows only cron jobs in Schedules while retaining event-driven work types in the run filter", () => {
    const eventData: JobOverview = { ...data, jobs: { jobs: [...data.jobs.jobs, {
      ...data.jobs.jobs[0], key: "platform-email-test", name: "Event-only delivery", triggers: [{ type: "event", eventName: "email/requested" }],
    }] } };
    const html = renderToStaticMarkup(createElement(JobOperations, { data: eventData, view: "definitions", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain("Platform test");
    expect(html).not.toContain("Event-only delivery");
  });
  it("does not disguise a failed API load as a healthy empty queue", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data: null, view: "runs", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("queue state is unknown");
  });
  it("highlights missing workers and dead-letter intervention while showing ready and delayed backlog", () => {
    const html = renderToStaticMarkup(createElement(JobOperations, { data, view: "overview", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain("No live pg-boss workers are reporting");
    expect(html).toContain("dead-lettered jobs await intervention");
    expect(html).toContain("Inspect dead letters");
    expect(html).toContain("ready now");
    expect(html).toContain("delayed");
    expect(html).toContain("Oldest due");
  });
  it("shows live worker queue assignments without a false offline warning", () => {
    const live: JobOverview = { ...data, stats: { ...data.stats, workers: [{
      id: "22222222-2222-4222-8222-222222222222", name: "worker-1", host: "host-1", live: true,
      heartbeatAt: "2026-10-19T12:00:00Z", activeJobs: 1, queues: ["platform-test"],
    }] } };
    const html = renderToStaticMarkup(createElement(JobOperations, { data: live, view: "overview", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).not.toContain("No live pg-boss workers are reporting");
    expect(html).toContain("worker-1");
    expect(html).toContain("host-1");
  });
  it("orders worker diagnostics by latest heartbeat first without mutating the source list", () => {
    const workers: JobOverview["stats"]["workers"] = [
      { id: "oldest", name: "oldest-worker", host: "host", live: true, heartbeatAt: "2026-10-19T08:00:00Z", activeJobs: 0, queues: [] },
      { id: "latest", name: "latest-worker", host: "host", live: true, heartbeatAt: "2026-10-20T08:00:00Z", activeJobs: 0, queues: [] },
      { id: "middle", name: "middle-worker", host: "host", live: true, heartbeatAt: "2026-10-19T18:00:00Z", activeJobs: 0, queues: [] },
    ];
    const html = renderToStaticMarkup(createElement(JobOperations, {
      data: { ...data, stats: { ...data.stats, workers } }, view: "overview", filters, limit: 50, onFilter: vi.fn(),
    }));
    expect(html.indexOf("latest-worker")).toBeLessThan(html.indexOf("middle-worker"));
    expect(html.indexOf("middle-worker")).toBeLessThan(html.indexOf("oldest-worker"));
    expect(workers.map((worker) => worker.id)).toEqual(["oldest", "latest", "middle"]);
  });
  it("filters and paginates worker history, resets on filter changes and clamps after refresh", async () => {
    const workers: JobOverview["stats"]["workers"] = Array.from({ length: 23 }, (_, index) => ({
      id: `worker-${index}`, name: `worker-${index}`, host: "host", live: index === 22,
      heartbeatAt: new Date(Date.UTC(2026, 9, 20, 0, index)).toISOString(), activeJobs: 0, queues: [],
    }));
    const props = { data: { ...data, stats: { ...data.stats, workers } }, view: "overview" as const, filters, limit: 50, onFilter: vi.fn() };
    let renderer!: ReactTestRenderer;
    await act(async () => { renderer = create(createElement(JobOperations, props)); });
    const names = () => renderer.root.findAllByType("p").filter((node) => node.props.title).map((node) => node.children.join(""));
    const pageButtons = () => renderer.root.findByProps({ "aria-label": "Worker diagnostics pagination" }).findAllByType("button");
    const stateButtons = () => renderer.root.findByProps({ "aria-label": "Worker state" }).findAllByType("button");
    expect(names()).toEqual(["worker-22"]);
    expect(pageButtons().map((button) => button.props.disabled)).toEqual([true, true]);
    await act(async () => stateButtons()[2].props.onClick());
    expect(names()).toHaveLength(10);
    expect(names()[0]).toBe("worker-22");
    await act(async () => pageButtons()[1].props.onClick());
    expect(names()).toHaveLength(10);
    expect(names()[0]).toBe("worker-12");
    await act(async () => pageButtons()[1].props.onClick());
    expect(names()).toEqual(["worker-2", "worker-1", "worker-0"]);
    expect(pageButtons()[1].props.disabled).toBe(true);
    await act(async () => pageButtons()[0].props.onClick());
    expect(names()[0]).toBe("worker-12");
    await act(async () => stateButtons()[1].props.onClick());
    expect(names()[0]).toBe("worker-21");
    expect(pageButtons()[0].props.disabled).toBe(true);
    await act(async () => pageButtons()[1].props.onClick());
    await act(async () => renderer.update(createElement(JobOperations, {
      ...props, data: { ...props.data, stats: { ...props.data.stats, workers: workers.slice(0, 1) } },
    })));
    expect(names()).toEqual(["worker-0"]);
    expect(pageButtons().map((button) => button.props.disabled)).toEqual([true, true]);
    await act(async () => stateButtons()[0].props.onClick());
    expect(names()).toEqual([]);
    expect(renderer.root.findAllByType("p").some((node) => node.children.join("").includes("No live workers."))).toBe(true);
    await act(async () => renderer.unmount());
  });
  it("shows the source retry evidence for a dead letter instead of the unexecuted copy's attempt count", () => {
    const letter: JobOverview = { ...data, runs: { total: 1, runs: [{
      ...data.runs.runs[0], jobKey: "platform-dead-letter", status: "created", isDeadLetter: true,
      sourceJobKey: "platform-test", sourceRunId: data.runs.runs[0].id, sourceRetryCount: 2, attempt: 0, maxAttempts: 1,
    }] } };
    const html = renderToStaticMarkup(createElement(JobOperations, { data: letter, view: "runs", filters, limit: 50, onFilter: vi.fn() }));
    expect(html).toContain("Source retries: 2");
    expect(html).not.toContain(">0/1<");
  });
});
