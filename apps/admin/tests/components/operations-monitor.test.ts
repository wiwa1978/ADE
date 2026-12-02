import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => createElement("a", { href }, children),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/api/admin", () => ({
  redriveBackgroundEventApi: vi.fn(),
  acknowledgeBillingReconciliationIssueApi: vi.fn(),
  reopenBillingReconciliationIssueApi: vi.fn(),
}));

import { OperationsMonitor } from "../../src/components/layout/backend/admin/operations/operations-monitor";

describe("OperationsMonitor", () => {
  it.each([
    ["activity", "User activity", "No user activity matches"],
    ["events", "Outbox events", "No background events match"],
    ["emails", "Email deliveries", "No email deliveries match"],
    ["drift", "Billing drift", "No reconciliation issues"],
  ])("shows unknown state rather than healthy empty data when %s cannot load", (initialTab, section, emptyMessage) => {
    const html = renderToStaticMarkup(createElement(OperationsMonitor, {
      stats: null, activityStats: null, activityEvents: null, events: null, emails: null,
      reconciliation: null, jobOverview: null, driftStatus: "open", initialTab,
      filters: { eventName: "", eventStatus: "", emailText: "", emailStatus: "", activitySearch: "", activityCategory: "", activityOutcome: "" },
      limit: 50, jobFilters: { jobKey: "", jobStatus: "", jobOffset: 0 },
    }));
    expect(html).toContain('role="alert"');
    expect(html).toContain(`${section} could not be loaded`);
    expect(html).toContain("state is unknown, not confirmed healthy");
    expect(html).not.toContain(emptyMessage);
    expect(html).not.toContain("Successful logins");
  });

  it("renders login, OAuth, synchronization counts and per-user events", () => {
    const html = renderToStaticMarkup(createElement(OperationsMonitor, {
      activityStats: {
        windowHours: 24,
        events: 8,
        successfulLogins: 2,
        metrics: [
          { key: "demo.connections", label: "OAuth connections", description: "Provider connections", value: 1 },
          { key: "demo.syncs", label: "Completed syncs", description: "Sync runs", value: 1 },
          { key: "demo.activities", label: "Activities synced", description: "Imported", value: 14 },
        ],
        failures: 1,
      },
      activityEvents: {
        total: 1,
        events: [{
          id: "11111111-1111-4111-8111-111111111111",
          category: "synchronization",
          action: "notes.sync.completed",
          outcome: "success",
          userId: "22222222-2222-4222-8222-222222222222",
          userName: "Ada Rider",
          userEmail: "ada@example.com",
          source: "worker",
          targetType: "sync_run",
          targetId: "run-1",
          requestId: null,
          ip: null,
          userAgent: null,
          durationMs: 2_500,
          errorCode: null,
          errorMessage: null,
          metadata: { activities: 14, wellness: 30, events: 5 },
          createdAt: "2026-08-12T10:00:00.000Z",
        }],
      },
      stats: {
        events: { total: 0, pending: 0, publishing: 0, published: 0, failed: 0 },
        emails: { total: 0, pending: 0, sending: 0, sent: 0, failed: 0 },
      },
      events: { total: 0, events: [] },
      emails: { total: 0, emails: [] },
      reconciliation: { latestRun: null, recentRuns: [], issues: [], total: 0 },
      driftStatus: "open",
      filters: {
        eventName: "",
        eventStatus: "",
        emailText: "",
        emailStatus: "",
        activitySearch: "",
        activityCategory: "",
        activityOutcome: "",
      },
      limit: 50,
      jobOverview: null,
      jobFilters: { jobKey: "", jobStatus: "", jobOffset: 0 },
      initialTab: "activity",
    }));

    expect(html).toContain("Successful logins");
    expect(html).toContain("OAuth connections");
    expect(html).toContain("Activities synced");
    expect(html).toContain("Ada Rider");
    expect(html).toContain("notes.sync.completed");
    expect(html).toContain("14 activities · 30 wellness days · 5 calendar events");
  });

  it.each([
    ["events", "Event name", "Search activity", "Search email deliveries"],
    ["emails", "Search email deliveries", "Event name", "Search activity"],
    ["activity", "Search activity", "Event name", "Search email deliveries"],
  ])("limits %s filters to their own section", (initialTab, ownFilter, otherFilter, anotherFilter) => {
    const html = renderToStaticMarkup(createElement(OperationsMonitor, {
      stats: { events: { total: 0, pending: 0, publishing: 0, published: 0, failed: 0 }, emails: { total: 0, pending: 0, sending: 0, sent: 0, failed: 0 } },
      activityStats: null, activityEvents: { total: 0, events: [] }, events: { total: 0, events: [] }, emails: { total: 0, emails: [] },
      reconciliation: null, jobOverview: null, driftStatus: "open", initialTab,
      filters: { eventName: "", eventStatus: "", emailText: "", emailStatus: "", activitySearch: "", activityCategory: "", activityOutcome: "" },
      limit: 50, jobFilters: { jobKey: "", jobStatus: "", jobOffset: 0 },
    }));
    expect(html).toContain(`aria-label="${ownFilter}"`);
    expect(html).not.toContain(`aria-label="${otherFilter}"`);
    expect(html).not.toContain(`aria-label="${anotherFilter}"`);
    expect(html).not.toContain("Filter user activity, background events");
  });
});
