import type { Handler } from "hono";
import type { PlatformDbTransaction } from "@platform/platform-db";
import type { AppEnv } from "../context";
import { OperationRefused, type MeteredOperationService } from "../modules/billing/metered-operations";

const registered = new WeakMap<Function, string>();
export function isMeteredHandler(handler: Function, capability: string) { return registered.get(handler) === capability; }
export function registerMeteredHandler<T extends Function>(handler: T, capability: string): T {
  registered.set(handler, capability);
  return handler;
}
/** Work receives the transaction that also owns the debit and idempotency result. */
export function createMeteredRouteHandler<T>(service: MeteredOperationService, capability: string, work: (tx: PlatformDbTransaction, input: { userId: string; body: unknown }) => Promise<T>): Handler<AppEnv> {
  const handler: Handler<AppEnv> = async (c) => {
    const userId = c.get("authUser")?.id;
    if (!userId) return c.json({ success: false, error: { message: "Authentication required" } }, 401);
    try {
      const body: unknown = await c.req.json();
      const output = await service.execute({ userId, key: c.req.header("idempotency-key") ?? "", capability, request: { method: c.req.method, path: c.req.path, body } }, (tx) => work(tx, { userId, body }));
      return c.json({ success: true, data: output.result });
    } catch (error) {
      if (error instanceof OperationRefused) return c.json({ success: false, error: { message: error.message } }, error.status);
      if (error instanceof SyntaxError) return c.json({ success: false, error: { message: "Invalid JSON" } }, 400);
      throw error;
    }
  };
  registered.set(handler, capability);
  return handler;
}
