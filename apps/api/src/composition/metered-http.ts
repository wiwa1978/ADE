import type { Handler } from "hono";
import { z } from "zod";
import type { PlatformDbTransaction } from "@platform/platform-db";
import type { AppEnv } from "../context";
import type { CapabilityService } from "../modules/billing/capability-service";
import { OperationRefused, type MeteredOperationService } from "../modules/billing/metered-operations";
import { registerMeteredHandler } from "./metered-route";

const savedResponseSchema = z.object({ status: z.number().int().min(200).max(299), headers: z.record(z.string(), z.string()), body: z.string() });
class UnsuccessfulResponse extends Error {
  constructor(readonly response: Response) { super("Feature did not complete successfully"); }
}

/** Adapts an existing HTTP feature to the atomic executor; product work supplies its transaction binding. */
export function createMeteredHttpHandler(input: {
  capability: string;
  name: string;
  creditReadMode?: "snapshot" | "current";
  capabilities: CapabilityService;
  operations: MeteredOperationService;
  run<T>(tx: PlatformDbTransaction, userId: string, work: () => Promise<T>): Promise<T>;
  handler: Handler<AppEnv>;
}): Handler<AppEnv> {
  return registerMeteredHandler(async (c, next) => {
    const userId = c.get("authUser")?.id;
    if (!userId) return c.json({ success: false, error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401);
    const definition = input.capabilities.definitions.get(input.capability);
    const access = (await input.capabilities.resolveAccess(userId)).get(input.capability);
    const cost = definition?.consumption === "credits" ? definition.creditCost : undefined;
    const url = new URL(c.req.url);
    url.searchParams.sort();
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    const request = { method: read ? "GET" : c.req.method, path: url.pathname, query: url.search, body: read ? "" : await c.req.raw.clone().text() };
    const key = c.req.header("idempotency-key");
    const approved = c.req.header("x-credit-cost");
    const respond = (value: unknown, replayed: boolean) => {
      const result = savedResponseSchema.parse(value);
      return new Response(c.req.method === "HEAD" || result.status === 204 || result.status === 205 ? null : Buffer.from(result.body, "base64"), { status: result.status, headers: { ...result.headers, "cache-control": "private, no-store", "x-credit-replayed": String(replayed) } });
    };
    try {
      // Replay precedes today's price/plan: a retry never repeats previously completed work.
      if (key) {
        const stored = await input.operations.replay({ userId, key, capability: input.capability, request });
        if (stored) return respond(stored.result, true);
      }
      // Plans, transaction entitlements and zero-priced features return current data.
      if (access?.status === "granted") return input.handler(c, next);
      if (cost === undefined || cost <= 0) return c.json({ success: false, error: { code: "FORBIDDEN", message: "Capability not granted" } }, 403);
      // Reading an already purchased result never incurs a new charge, even with a zero balance.
      if (read && !key && c.req.header("x-credit-refresh") !== "true") {
        const stored = await input.operations.saved(userId, input.capability, request);
        if (stored) {
          if (input.creditReadMode === "current") {
            c.header("cache-control", "private, no-store");
            return input.handler(c, next);
          }
          return respond(stored.result, true);
        }
      }
      if (!key || approved !== String(cost) || c.req.method === "HEAD") {
        return c.json({ success: false, error: { code: "CREDIT_CONFIRMATION_REQUIRED", message: `${input.name} costs ${cost} credits`, details: {
          capability: input.capability, name: input.name, cost, path: url.pathname + url.search,
          reason: access?.status === "denied" ? access.reason : "confirmation_required",
        } } }, 402);
      }
      const output = await input.operations.execute({ userId, key, capability: input.capability, request, approvedCost: cost, maxResultBytes: 8 * 1024 * 1024 }, tx => input.run(tx, userId, async () => {
        const response = await input.handler(c, next) ?? c.res;
        if (!response.ok) throw new UnsuccessfulResponse(response);
        const bytes = await response.arrayBuffer();
        // Cookie/auth headers and CORS policy are never stored or replayed from an operation.
        const headers = Object.fromEntries(["content-type", "content-disposition"].flatMap(name => response.headers.has(name) ? [[name, response.headers.get(name)!]] : []));
        return { status: response.status, headers, body: Buffer.from(bytes).toString("base64") };
      }));
      return respond(output.result, output.replayed);
    } catch (error) {
      if (error instanceof UnsuccessfulResponse) return error.response;
      if (error instanceof OperationRefused) return c.json({ success: false, error: { code: "CREDIT_OPERATION_REFUSED", message: error.message } }, error.status);
      throw error;
    }
  }, input.capability);
}
