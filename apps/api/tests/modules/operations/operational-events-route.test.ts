import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { registerAdminOperationsRoutes } from "../../../src/routes/admin-operations";
import type { AppEnv } from "../../../src/context";

describe("admin operational activity routes", () => {
  it("returns filtered user activity with production statistics", async () => {
    const createdAt = new Date("2026-08-12T10:00:00.000Z");
    const operationalEventsService = {
      stats: vi.fn().mockResolvedValue({
        windowHours: 24,
        events: 8,
        successfulLogins: 2,
        oauthConnections: 1,
        completedSyncs: 1,
        activitiesSynced: 14,
        failures: 1,
      }),
      list: vi.fn().mockResolvedValue({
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
          metadata: { activities: 14 },
          createdAt,
        }],
      }),
    };
    const app = new Hono<AppEnv>();
    registerAdminOperationsRoutes(app, { operationalEventsService } as never);

    const stats = await app.request("/operations/activity-stats");
    expect(stats.status).toBe(200);
    await expect(stats.json()).resolves.toMatchObject({
      success: true,
      data: { successfulLogins: 2, activitiesSynced: 14, failures: 1 },
    });

    const events = await app.request("/operations/activity-events?limit=25&category=synchronization&outcome=success&search=Ada");
    expect(events.status).toBe(200);
    expect(operationalEventsService.list).toHaveBeenCalledWith({
      limit: 25,
      offset: 0,
      category: "synchronization",
      outcome: "success",
      search: "Ada",
    });
    await expect(events.json()).resolves.toMatchObject({
      success: true,
      data: {
        total: 1,
        events: [{ createdAt: createdAt.toISOString(), metadata: { activities: 14 } }],
      },
    });
  });

  it("rejects invalid operational activity filters", async () => {
    const operationalEventsService = { list: vi.fn(), stats: vi.fn() };
    const app = new Hono<AppEnv>();
    registerAdminOperationsRoutes(app, { operationalEventsService } as never);

    const response = await app.request("/operations/activity-events?category=payments");
    expect(response.status).toBe(400);
    expect(operationalEventsService.list).not.toHaveBeenCalled();
  });
});
