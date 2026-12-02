import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { accountClosures, meteredOperations, type PlatformDb, type PlatformDbTransaction } from "@platform/platform-db";
import type { CapabilityService } from "./capability-service";
import { applyCreditDelta } from "./service";

export class OperationRefused extends Error {
  constructor(message: string, readonly status: 400 | 402 | 403 | 409) { super(message); }
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, val]) => `${JSON.stringify(key)}:${canonical(val)}`).join(",")}}`;
}
function fingerprintOf(capability: string, request: unknown) {
  return createHash("sha256").update(canonical({ capability, request })).digest("hex");
}
export function createMeteredOperationService(deps: { db: PlatformDb; capabilities: CapabilityService }) {
  async function replay(input: { userId: string; key: string; capability: string; request: unknown }) {
    if (!input.key || input.key.length > 200) throw new OperationRefused("A bounded Idempotency-Key is required", 400);
    if (await deps.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, input.userId) })) throw new OperationRefused("Account closure is in progress", 403);
    const stored = await deps.db.query.meteredOperations.findFirst({ where: and(eq(meteredOperations.userId, input.userId), eq(meteredOperations.key, input.key)) });
    if (stored && stored.fingerprint !== fingerprintOf(input.capability, input.request)) throw new OperationRefused("Idempotency key belongs to a different operation", 409);
    return stored;
  }
  async function saved(userId: string, capability: string, request: unknown) {
    if (await deps.db.query.accountClosures.findFirst({ where: eq(accountClosures.userId, userId) })) throw new OperationRefused("Account closure is in progress", 403);
    return deps.db.query.meteredOperations.findFirst({
      where: and(eq(meteredOperations.userId, userId), eq(meteredOperations.fingerprint, fingerprintOf(capability, request))),
      orderBy: desc(meteredOperations.createdAt),
    });
  }
  async function execute<T>(input: { userId: string; key: string; capability: string; request: unknown; approvedCost?: number; maxResultBytes?: number }, work: (tx: PlatformDbTransaction) => Promise<T>): Promise<{ result: T; replayed: boolean }> {
    if (!input.key || input.key.length > 200) throw new OperationRefused("A bounded Idempotency-Key is required", 400);
    const fingerprint = fingerprintOf(input.capability, input.request);
    return deps.db.transaction(async (tx) => {
      await tx.execute(sql`select id from "user" where id = ${input.userId} for update`);
      if (await tx.query.accountClosures.findFirst({ where: eq(accountClosures.userId, input.userId) })) throw new OperationRefused("Account closure is in progress", 403);
      const stored = await tx.query.meteredOperations.findFirst({ where: and(eq(meteredOperations.userId, input.userId), eq(meteredOperations.key, input.key)) });
      if (stored) {
        if (stored.fingerprint !== fingerprint) throw new OperationRefused("Idempotency key belongs to a different operation", 409);
        return { result: stored.result as T, replayed: true };
      }
      const access = (await deps.capabilities.resolveAccess(input.userId, tx)).get(input.capability);
      if (!access || access.status === "denied") throw new OperationRefused("Capability not available", access?.status === "denied" && access.reason === "insufficient_credits" ? 402 : 403);
      if (access.status === "consumable") {
        if (input.approvedCost !== undefined && access.cost !== input.approvedCost) throw new OperationRefused("The credit price changed; confirm the current price", 409);
        try {
          await applyCreditDelta(tx, { userId: input.userId, amount: -access.cost, type: "usage", description: `Operation: ${input.capability}`, referenceType: "feature_usage", referenceId: input.key, metadata: { capability: input.capability, fingerprint } });
        } catch (error) {
          if (error instanceof Error && error.message === "Insufficient credits") throw new OperationRefused(error.message, 402);
          throw error;
        }
      }
      // All durable work MUST use this transaction. External effects belong in a transactional outbox.
      const result = await work(tx);
      const encoded = JSON.stringify(result);
      const maxBytes = Math.min(input.maxResultBytes ?? 64 * 1024, 8 * 1024 * 1024);
      if (!encoded || Buffer.byteLength(encoded) > maxBytes) throw new Error(`Operation result exceeds ${maxBytes} bytes`);
      const persisted: T = JSON.parse(encoded);
      await tx.insert(meteredOperations).values({ userId: input.userId, key: input.key, fingerprint, result: persisted });
      return { result: persisted, replayed: false };
    });
  }
  return { execute, saved, replay };
}
export type MeteredOperationService = ReturnType<typeof createMeteredOperationService>;
