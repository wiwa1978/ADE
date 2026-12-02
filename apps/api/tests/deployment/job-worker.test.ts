import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: execute }));

import { configureJobWorker, withJobWorker } from "../../../../scripts/configure-job-worker";

const app = {
  id: "/subscriptions/test/resourceGroups/test/providers/Microsoft.App/containerApps/api",
  properties: {
    latestRevisionName: "api--old", provisioningState: "Succeeded",
    template: { containers: [{ name: "api", image: "registry/api:release" }] },
  },
};
const ready = {
  ...app,
  properties: { ...app.properties, latestRevisionName: "api--worker", template: withJobWorker(app.properties.template) },
};

beforeEach(() => { execute.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe("worker configuration provisioning", () => {
  it("accepts an empty asynchronous PATCH response and reads the confirmed revision", async () => {
    execute.mockReturnValueOnce(JSON.stringify(app)).mockReturnValueOnce("").mockReturnValueOnce(JSON.stringify(ready));
    await expect(configureJobWorker("test", "api")).resolves.toBe("api--worker");
    expect(execute.mock.calls[1][1]).toEqual(expect.arrayContaining(["patch", "--output", "none"]));
    expect(execute.mock.calls[2][1]).toEqual(expect.arrayContaining(["containerapp", "show"]));
  });

  it("waits for provisioning rather than reporting an unconfirmed revision", async () => {
    vi.useFakeTimers();
    execute.mockReturnValueOnce(JSON.stringify(app)).mockReturnValueOnce("")
      .mockReturnValueOnce(JSON.stringify({ ...ready, properties: { ...ready.properties, provisioningState: "Updating" } }))
      .mockReturnValueOnce(JSON.stringify(ready));
    const result = expect(configureJobWorker("test", "api")).resolves.toBe("api--worker");
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it("reports failed provisioning explicitly", async () => {
    execute.mockReturnValueOnce(JSON.stringify(app)).mockReturnValueOnce("")
      .mockReturnValueOnce(JSON.stringify({ ...ready, properties: { ...ready.properties, provisioningState: "Failed" } }));
    await expect(configureJobWorker("test", "api")).rejects.toThrow("Worker configuration for api failed");
  });

  it("times out when the expected worker never appears", async () => {
    vi.useFakeTimers();
    execute.mockReturnValue(JSON.stringify(app)).mockReturnValueOnce(JSON.stringify(app)).mockReturnValueOnce("");
    const result = expect(configureJobWorker("test", "api")).rejects.toThrow("did not complete within ten minutes");
    await vi.advanceTimersByTimeAsync(600_000);
    await result;
    expect(execute).toHaveBeenCalledTimes(62);
  });
});
