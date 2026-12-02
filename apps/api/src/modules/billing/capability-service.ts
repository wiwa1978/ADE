import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

import type { CapabilityAccess, CapabilityDefinition, CapabilityKey } from "@platform/module-contracts";
import {
  transactionEntitlements,
  accountClosures,
  meteredOperations,
  userSubscriptions,
  user,
  type PlatformDb,
  type PlatformDbExecutor,
} from "@platform/platform-db";
import type { ConsumeCreditsResponse } from "@platform/contracts/wire";

import { CapabilityDomainError } from "./errors";
import { subscriptionAccessCondition } from "./subscription-service";

type CapabilityConsumptionInput = {
  idempotencyKey: string;
  description?: string;
  metadata?: Record<string, unknown>;
};

type CapabilityServiceDeps = {
  db: PlatformDb;
  bypassBillingRestrictions?: boolean;
  definitions: readonly CapabilityDefinition[];
  consumeCredits: (
    userId: string,
    input: CapabilityConsumptionInput & { featureKey: string },
  ) => Promise<ConsumeCreditsResponse>;
  getCreditBalance: (userId: string, executor?: PlatformDbExecutor) => Promise<{ balance: string }>;
};

export function createCapabilityService(deps: CapabilityServiceDeps) {
  const bypassBillingRestrictions = deps.bypassBillingRestrictions ?? false;
  const definitions = new Map(deps.definitions.map((definition) => [definition.key, definition]));

  /**
   * Resolves every declared capability to a single answer that is independent of which
   * billing model funds it. Subscriptions and one-off entitlements resolve to `granted`;
   * a credits-funded capability resolves to `consumable` when the balance covers its cost.
   *
   * Grants are checked before credits on purpose: a subscriber who also holds credits
   * must not be metered for something their plan already includes.
   */
  async function resolveAccess(userId: string, executor: PlatformDbExecutor = deps.db): Promise<Map<CapabilityKey, CapabilityAccess>> {
    if (bypassBillingRestrictions) {
      return new Map(deps.definitions.map((definition) => [
        definition.key,
        { status: "granted", via: "free" } satisfies CapabilityAccess,
      ]));
    }

    // Read the account flag from the current executor, never a session/JWT cache.
    // In metered work this shares the transaction and user lock with the debit.
    const account = await executor.query.user.findFirst({
      where: eq(user.id, userId),
      columns: { fullProductAccess: true },
    });
    if (account?.fullProductAccess) {
      return new Map(deps.definitions.map((definition) => [
        definition.key,
        { status: "granted", via: "full_product_access" } satisfies CapabilityAccess,
      ]));
    }

    const hasMetered = deps.definitions.some((definition) => definition.consumption === "credits" && (definition.creditCost ?? 0) > 0);

    const [subscriptions, entitlements, credits] = await Promise.all([
      executor
        .select({ planKey: userSubscriptions.planKey })
        .from(userSubscriptions)
        .where(and(
          eq(userSubscriptions.userId, userId),
          subscriptionAccessCondition(),
        )),
      executor
        .select({ productKey: transactionEntitlements.productKey })
        .from(transactionEntitlements)
        .where(and(
          eq(transactionEntitlements.userId, userId),
          eq(transactionEntitlements.status, "available"),
        )),
      hasMetered ? deps.getCreditBalance(userId, executor) : Promise.resolve(null),
    ]);
    const planKeys = new Set(subscriptions.map((subscription) => subscription.planKey));
    const productKeys = new Set(entitlements.map((entitlement) => entitlement.productKey));
    const balance = credits ? Number(credits.balance) : 0;

    const access = new Map<CapabilityKey, CapabilityAccess>();
    for (const definition of deps.definitions) {
      const cost = definition.consumption === "credits" ? definition.creditCost ?? 0 : null;
      if (definition.defaultAccess === "allowed") {
        access.set(definition.key, { status: "granted", via: "free" });
      } else if (definition.grants?.plans?.some((planKey) => planKeys.has(planKey))) {
        access.set(definition.key, { status: "granted", via: "plan" });
      } else if (definition.grants?.transactionProducts?.some((productKey) => productKeys.has(productKey))) {
        access.set(definition.key, { status: "granted", via: "entitlement" });
      } else if (cost !== null) {
        access.set(definition.key, cost === 0 ? { status: "granted", via: "free" } : balance >= cost
          ? { status: "consumable", via: "credits", cost, balance }
          : { status: "denied", reason: "insufficient_credits" });
      } else {
        access.set(definition.key, {
          status: "denied",
          reason: definition.grants?.plans?.length ? "requires_plan" : "requires_purchase",
        });
      }
    }
    return access;
  }

  /**
   * Keys the user may exercise right now, metered ones included. Callers that need to know
   * whether exercising the capability will cost the user something must use `resolveAccess`.
   */
  async function resolveForUser(userId: string) {
    return [...await resolveAccess(userId)]
      .filter(([, value]) => value.status === "granted" || value.status === "consumable")
      .map(([key]) => key);
  }

  /** Embedded data and background work require an actual grant, not merely an affordable price. */
  async function resolveGrantedForUser(userId: string, executor: PlatformDbExecutor = deps.db) {
    return [...await resolveAccess(userId, executor)]
      .filter(([, value]) => value.status === "granted")
      .map(([key]) => key);
  }

  async function consumeEntitlement(userId: string, definition: CapabilityDefinition, input: CapabilityConsumptionInput) {
    const productKeys = definition.grants?.transactionProducts ?? [];
    if (productKeys.length === 0) {
      throw new CapabilityDomainError(`Capability has no transaction product grants: ${definition.key}`, "rejected");
    }

    return deps.db.transaction(async (tx) => {
      await tx.execute(sql`select id from "user" where id = ${userId} for update`);
      const fingerprint = createHash("sha256").update(`entitlement-consume:${definition.key}`).digest("hex");
      const previous = await tx.query.meteredOperations.findFirst({ where: and(eq(meteredOperations.userId, userId), eq(meteredOperations.key, input.idempotencyKey)) });
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new CapabilityDomainError("Idempotency key was already used for another capability", "conflict");
        return previous.result as { capabilityKey: string; entitlementId: string; consumption: "entitlement" };
      }
      if (await tx.query.accountClosures.findFirst({ where: eq(accountClosures.userId, userId) })) throw new CapabilityDomainError("Account closure is in progress", "conflict");
      // Refund admission locks the order before its entitlements. Use that same
      // order and refuse consumption while the remote refund is unresolved.
      const [entitlement] = await tx.execute<{ id: string }>(sql`
        select e.id from transaction_entitlements e join transaction_orders o on o.id=e.order_id
        where e.user_id=${userId} and e.status='available' and o.status='paid'
          and e.product_key in (${sql.join(productKeys.map(key => sql`${key}`), sql`, `)})
        order by e.created_at limit 1 for update of o skip locked
      `);
      if (!entitlement) throw new CapabilityDomainError("No available entitlement for capability", "rejected");

      const [consumed] = await tx
        .update(transactionEntitlements)
        .set({ status: "consumed", consumedAt: new Date(), updatedAt: new Date() })
        .where(and(
          eq(transactionEntitlements.id, entitlement.id),
          eq(transactionEntitlements.status, "available"),
        ))
        .returning({ id: transactionEntitlements.id });
      if (!consumed) throw new CapabilityDomainError("Capability entitlement was already consumed", "conflict");

      const result = { capabilityKey: definition.key, entitlementId: consumed.id, consumption: "entitlement" as const };
      await tx.insert(meteredOperations).values({ userId, key: input.idempotencyKey, fingerprint, result });
      return result;
    });
  }

  async function consume(userId: string, capabilityKey: string, input: CapabilityConsumptionInput) {
    if (bypassBillingRestrictions) {
      if (!definitions.has(capabilityKey)) throw new CapabilityDomainError(`Unknown capability: ${capabilityKey}`, "rejected");
      return { capabilityKey, consumption: "none" as const };
    }

    const definition = definitions.get(capabilityKey);
    if (!definition) throw new CapabilityDomainError(`Unknown capability: ${capabilityKey}`, "rejected");

    const access = (await resolveAccess(userId)).get(capabilityKey);
    if (access?.status === "granted" && (access.via !== "entitlement" || definition.consumption !== "entitlement")) return { capabilityKey, consumption: "none" as const };

    if (definition.consumption === "credits") {
      const result = await deps.consumeCredits(userId, { ...input, featureKey: capabilityKey });
      return { capabilityKey, consumption: "credits" as const, ...result };
    }
    if (definition.consumption === "entitlement") {
      return consumeEntitlement(userId, definition, input);
    }

    if (access?.status === "denied") throw new CapabilityDomainError("Capability not granted", "rejected");

    if (!(await resolveForUser(userId)).includes(capabilityKey)) {
      throw new CapabilityDomainError("Capability not granted", "rejected");
    }
    return { capabilityKey, consumption: "none" as const };
  }

  return { definitions, bypassBillingRestrictions, resolveAccess, resolveForUser, resolveGrantedForUser, consume };
}

export type CapabilityService = ReturnType<typeof createCapabilityService>;
