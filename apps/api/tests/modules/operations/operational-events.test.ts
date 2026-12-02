import { describe, expect, it, vi } from "vitest";

import { operationalEvents } from "@platform/platform-db";

import { createOperationalEventsService } from "../../../src/modules/operations/operational-events";

describe("createOperationalEventsService", () => {
  it("persists redacted, bounded production events", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "event-1" }]);
    const values = vi.fn().mockReturnValue({ returning });
    const db = { insert: vi.fn().mockReturnValue({ values }) };
    const service = createOperationalEventsService({ db } as never);

    await expect(service.record({
      category: "synchronization",
      action: "notes.sync.failed",
      outcome: "failure",
      userId: "11111111-1111-4111-8111-111111111111",
      source: "worker",
      targetType: "sync_run",
      targetId: "run-1",
      durationMs: 123.9,
      errorCode: "provider_sync_failed",
      errorMessage: "Authorization: Bearer abc.def.ghi",
      metadata: { activities: 14, accessToken: "provider-secret" },
    })).resolves.toEqual({ success: true, event: { id: "event-1" } });

    expect(db.insert).toHaveBeenCalledWith(operationalEvents);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      action: "notes.sync.failed",
      durationMs: 123,
      errorMessage: "Authorization: [redacted]",
      metadata: { activities: 14, accessToken: "[redacted]" },
    }));
  });

  it("keeps the source operation successful when observability storage is unavailable", async () => {
    const db = {
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockRejectedValue(new Error("database unavailable")),
        }),
      }),
    };
    const service = createOperationalEventsService({ db } as never);

    await expect(service.record({
      category: "authentication",
      action: "authentication.login",
      outcome: "success",
      source: "web",
    })).resolves.toEqual({ success: false, error: "Failed to record operational event" });
  });

  it("removes operational events after the 90-day retention window", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "old-1" }, { id: "old-2" }]);
    const where = vi.fn().mockReturnValue({ returning });
    const db = { delete: vi.fn().mockReturnValue({ where }) };
    const service = createOperationalEventsService({
      db,
      now: () => new Date("2026-08-12T12:00:00.000Z"),
    } as never);

    await expect(service.cleanup()).resolves.toEqual({ deleted: 2 });
    expect(db.delete).toHaveBeenCalledWith(operationalEvents);
    expect(where).toHaveBeenCalledOnce();
  });
});
