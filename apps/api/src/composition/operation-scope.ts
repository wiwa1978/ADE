import { AsyncLocalStorage } from "node:async_hooks";
import type { PlatformDbTransaction } from "@platform/platform-db";

/** Request-scoped transaction binding for a module's injected database, never a process-wide mutation. */
export function createOperationScope<TDb extends object>(database: TDb) {
  const context = new AsyncLocalStorage<{ tx: PlatformDbTransaction; userId: string; capability: string }>();
  const db = new Proxy(database, {
    get(target, property) {
      const executor = context.getStore()?.tx ?? target;
      const value: unknown = Reflect.get(executor, property, executor);
      return typeof value === "function" ? value.bind(executor) : value;
    },
  });
  return {
    db,
    current: () => context.getStore(),
    run<TResult>(tx: PlatformDbTransaction, userId: string, capability: string, work: () => Promise<TResult>) {
      return context.run({ tx, userId, capability }, work);
    },
  };
}
