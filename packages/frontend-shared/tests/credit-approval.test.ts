import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithCreditApproval, registerCreditApprover } from "../src/credit-approval";

const quote = () => Response.json({ error: { code: "CREDIT_CONFIRMATION_REQUIRED", details: { capability: "test.feature", name: "Feature", cost: 2, path: "/api/feature", reason: "confirmation_required" } } }, { status: 402 });
const unregister: Array<() => void> = [];
afterEach(() => { for (const dispose of unregister.splice(0)) dispose(); });
describe("credit approval transport", () => {
  it("does not approve server renders or zero-cost successful responses", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(quote()).mockResolvedValueOnce(Response.json({ free: true }));
    expect((await fetchWithCreditApproval(fetcher, "/api/feature", {})).status).toBe(402);
    expect((await fetchWithCreditApproval(fetcher, "/api/feature", {})).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does no second request when the customer declines", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(quote());
    const approve = vi.fn(async () => false);
    await fetchWithCreditApproval(fetcher, "/api/feature", {}, approve);
    expect(approve).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledOnce();
  });
  it("sends the approved server price and reuses its key after a lost response", async () => {
    const approve = vi.fn(async () => true); unregister.push(registerCreditApprover("alice", approve));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(quote()).mockRejectedValueOnce(new Error("connection lost")).mockResolvedValueOnce(Response.json({ replay: true }));
    const key = vi.fn(() => "stable-key");
    await expect(fetchWithCreditApproval(fetcher, "/api/feature", { method: "POST", body: "same" }, undefined, key)).rejects.toThrow("connection lost");
    const result = await fetchWithCreditApproval(fetcher, "/api/feature", { method: "POST", body: "same" }, undefined, key);
    expect(await result.json()).toEqual({ replay: true }); expect(approve).toHaveBeenCalledOnce(); expect(key).toHaveBeenCalledOnce();
    for (const [, init] of fetcher.mock.calls.slice(1)) {
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("stable-key");
      expect(new Headers(init?.headers).get("X-Credit-Cost")).toBe("2");
    }
  });
  it("retains authorization across an ambiguous 500 and a JWT refresh", async () => {
    const token = (exp: number) => `Bearer e30.${btoa(JSON.stringify({ sub: "alice", iss: "api", exp }))}.signature`;
    const approve = vi.fn(async () => true);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(quote()).mockResolvedValueOnce(new Response("Uncertain", { status: 500 })).mockResolvedValueOnce(Response.json({ replay: true }));
    await fetchWithCreditApproval(fetcher, "/api/rotating", { headers: { Authorization: token(1) } }, approve, () => "same-operation");
    await fetchWithCreditApproval(fetcher, "/api/rotating", { headers: { Authorization: token(2) } }, approve);
    expect(approve).toHaveBeenCalledOnce();
    expect(new Headers(fetcher.mock.calls[2]?.[1]?.headers).get("Idempotency-Key")).toBe("same-operation");
  });
  it("coalesces concurrent identical requests into one approved operation", async () => {
    const approve = vi.fn(async () => true);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(quote()).mockResolvedValueOnce(Response.json({ result: 1 }));
    const results = await Promise.all([1, 2].map(() => fetchWithCreditApproval(fetcher, "/api/concurrent", {}, approve)));
    expect(await results[0]!.json()).toEqual({ result: 1 }); expect(await results[1]!.json()).toEqual({ result: 1 });
    expect(approve).toHaveBeenCalledOnce(); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not coalesce a fresh purchase with an in-flight saved read", async () => {
    let finishRead!: (response: Response) => void;
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }))
      .mockResolvedValueOnce(quote())
      .mockResolvedValueOnce(Response.json({ fresh: true }));
    const approve = vi.fn(async () => true);
    const saved = fetchWithCreditApproval(fetcher, "/api/separate-refresh", {}, approve);
    const fresh = await fetchWithCreditApproval(fetcher, "/api/separate-refresh", { headers: { "X-Credit-Refresh": "true" } }, approve);
    expect(await fresh.json()).toEqual({ fresh: true });
    finishRead(Response.json({ saved: true }));
    expect(await (await saved).json()).toEqual({ saved: true });
    expect(approve).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("clears pending authorization on account changes", async () => {
    unregister.push(registerCreditApprover("alice", async () => true));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(quote()).mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(quote());
    await expect(fetchWithCreditApproval(fetcher, "/api/feature", {})).rejects.toThrow("lost");
    unregister.push(registerCreditApprover("bob", async () => false));
    await fetchWithCreditApproval(fetcher, "/api/feature", {});
    expect(new Headers(fetcher.mock.calls[2]?.[1]?.headers).has("Idempotency-Key")).toBe(false);
  });
  it("does not offer an impossible purchase with insufficient balance", async () => {
    const approve = vi.fn(async () => true);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: "CREDIT_CONFIRMATION_REQUIRED", details: { capability: "f", name: "Feature", cost: 2, path: "/api/f", reason: "insufficient_credits" } } }, { status: 402 }));
    await fetchWithCreditApproval(fetcher, "/api/f", {}, approve);
    expect(approve).not.toHaveBeenCalled(); expect(fetcher).toHaveBeenCalledOnce();
  });
});
