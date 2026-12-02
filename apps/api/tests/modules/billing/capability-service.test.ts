import "../../support/mock-billing-catalog";
import { describe, expect, it, vi } from "vitest";

import { createCapabilityService } from "../../../src/modules/billing/capability-service";

const definitions = [
  { key: "free.read", defaultAccess: "allowed", consumption: "none" },
  { key: "reports.export", defaultAccess: "denied", consumption: "none", grants: { plans: ["Gold"] } },
  { key: "content.open", defaultAccess: "denied", consumption: "entitlement", grants: { transactionProducts: ["contentPack"] } },
  { key: "ai.run", defaultAccess: "denied", consumption: "credits", creditCost: 2 },
] as const;

function resolvedSelect(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(rows),
    }),
  };
}

function creditBalance(balance: string) {
  return vi.fn(async () => ({ balance }));
}

/**
 * resolveAccess issues the subscription select before the entitlement select, and a test may
 * resolve more than once; alternating by call keeps the fixture stable across both.
 */
function capabilityDb(plans: readonly unknown[], products: readonly unknown[]) {
  let call = 0;
  return {
    query: { user: { findFirst: vi.fn().mockResolvedValue({ fullProductAccess: false }) } },
    select: vi.fn(() => resolvedSelect([...(call++ % 2 === 0 ? plans : products)])),
  } as never;
}

describe("capability service", () => {
  it("grants all declared capabilities without credit or entitlement consumption for full-access users", async () => {
    const account = { fullProductAccess: true };
    const db = { query: { user: { findFirst: vi.fn(async () => account) } }, select: vi.fn() };
    const consumeCredits = vi.fn();
    const getCreditBalance = vi.fn();
    const service = createCapabilityService({ db: db as never, definitions, consumeCredits, getCreditBalance });
    expect(await service.resolveGrantedForUser("owner")).toEqual(definitions.map(item => item.key));
    for (const definition of definitions) {
      expect(await service.consume("owner", definition.key, { idempotencyKey: "test" })).toEqual({ capabilityKey: definition.key, consumption: "none" });
    }
    expect(db.select).not.toHaveBeenCalled();
    expect(consumeCredits).not.toHaveBeenCalled();
    expect(getCreditBalance).not.toHaveBeenCalled();
    await expect(service.consume("owner", "unregistered", { idempotencyKey: "test" })).rejects.toThrow("Unknown capability");
  });

  it("maps active plans and available transaction products to capability keys", async () => {
    const db = {
      query: { user: { findFirst: vi.fn().mockResolvedValue({ fullProductAccess: false }) } },
      select: vi.fn()
        .mockReturnValueOnce(resolvedSelect([{ planKey: "Gold" }]))
        .mockReturnValueOnce(resolvedSelect([{ productKey: "contentPack" }])),
    };
    const service = createCapabilityService({
      db: db as never,
      definitions,
      consumeCredits: vi.fn(),
      getCreditBalance: creditBalance("100.00"),
    });

    await expect(service.resolveForUser("user-1")).resolves.toEqual([
      "free.read",
      "reports.export",
      "content.open",
      "ai.run",
    ]);
  });

  it("delegates credit consumption without accepting a client amount", async () => {
    const consumeCredits = vi.fn(async () => ({
      transactionId: "transaction-1",
      idempotencyKey: "request-12345678",
      balanceBefore: "5.00",
      balanceAfter: "3.00",
      alreadyProcessed: false,
    }));
    const service = createCapabilityService({
      db: capabilityDb([], []),
      definitions,
      consumeCredits,
      getCreditBalance: creditBalance("5.00"),
    });

    await expect(service.consume("user-1", "ai.run", {
      idempotencyKey: "request-12345678",
    })).resolves.toMatchObject({ capabilityKey: "ai.run", consumption: "credits", balanceAfter: "3.00" });
    expect(consumeCredits).toHaveBeenCalledWith("user-1", {
      featureKey: "ai.run",
      idempotencyKey: "request-12345678",
    });
  });

  it("delegates a retry even when the original debit exhausted the balance", async () => {
    const consumeCredits = vi.fn(async () => ({ transactionId: "original", idempotencyKey: "retry-key", balanceBefore: "2.00", balanceAfter: "0.00", alreadyProcessed: true }));
    const service = createCapabilityService({ db: capabilityDb([], []), definitions, consumeCredits, getCreditBalance: creditBalance("0.00") });
    await expect(service.consume("user-1", "ai.run", { idempotencyKey: "retry-key" })).resolves.toMatchObject({ alreadyProcessed: true, transactionId: "original" });
  });

  it("does not charge credits for a feature already unlocked by a transaction", async () => {
    const consumeCredits = vi.fn();
    const service = createCapabilityService({ db: capabilityDb([], [{ productKey: "unlock" }]), definitions: [{ key: "ai.run", defaultAccess: "denied", consumption: "credits", creditCost: 2, grants: { transactionProducts: ["unlock"] } }], consumeCredits, getCreditBalance: creditBalance("5.00") });
    await expect(service.consume("user-1", "ai.run", { idempotencyKey: "unlock-key" })).resolves.toEqual({ capabilityKey: "ai.run", consumption: "none" });
    expect(consumeCredits).not.toHaveBeenCalled();
  });

  // Regression: a credits-funded capability that is not granted by default or by any plan was
  // absent from resolveForUser entirely, so route gating on it returned 403 at any balance.
  it("treats an affordable credits capability as exercisable", async () => {
    const metered = [
      { key: "route.plan", defaultAccess: "denied", consumption: "credits", creditCost: 3 },
    ] as const;
    const db = capabilityDb([], []);
    const service = createCapabilityService({
      db: db as never,
      definitions: metered,
      consumeCredits: vi.fn(),
      getCreditBalance: creditBalance("3.00"),
    });

    await expect(service.resolveAccess("user-1")).resolves.toEqual(new Map([
      ["route.plan", { status: "consumable", via: "credits", cost: 3, balance: 3 }],
    ]));
    await expect(service.resolveForUser("user-1")).resolves.toEqual(["route.plan"]);
  });

  it("denies a credits capability the balance cannot cover", async () => {
    const metered = [
      { key: "route.plan", defaultAccess: "denied", consumption: "credits", creditCost: 3 },
    ] as const;
    const db = capabilityDb([], []);
    const service = createCapabilityService({
      db: db as never,
      definitions: metered,
      consumeCredits: vi.fn(),
      getCreditBalance: creditBalance("2.99"),
    });

    await expect(service.resolveAccess("user-1")).resolves.toEqual(new Map([
      ["route.plan", { status: "denied", reason: "insufficient_credits" }],
    ]));
    await expect(service.resolveForUser("user-1")).resolves.toEqual([]);
  });

  it("never meters a capability the subscription already covers", async () => {
    const mixed = [
      { key: "route.plan", defaultAccess: "denied", consumption: "credits", creditCost: 3, grants: { plans: ["Gold"] } },
    ] as const;
    const db = capabilityDb([{ planKey: "Gold" }], []);
    const service = createCapabilityService({
      db: db as never,
      definitions: mixed,
      consumeCredits: vi.fn(),
      getCreditBalance: creditBalance("100.00"),
    });

    await expect(service.resolveAccess("user-1")).resolves.toEqual(new Map([
      ["route.plan", { status: "granted", via: "plan" }],
    ]));
  });

  it("distinguishes why access was refused", async () => {
    const db = capabilityDb([], []);
    const service = createCapabilityService({
      db: db as never,
      definitions,
      consumeCredits: vi.fn(),
      getCreditBalance: creditBalance("0.00"),
    });

    const access = await service.resolveAccess("user-1");
    expect(access.get("reports.export")).toEqual({ status: "denied", reason: "requires_plan" });
    expect(access.get("content.open")).toEqual({ status: "denied", reason: "requires_purchase" });
  });

  it("grants every capability without reading or consuming billing state when bypassed", async () => {
    const db = { select: vi.fn() };
    const consumeCredits = vi.fn();
    const getCreditBalance = creditBalance("0.00");
    const service = createCapabilityService({
      db: db as never,
      bypassBillingRestrictions: true,
      definitions,
      consumeCredits,
      getCreditBalance,
    });

    await expect(service.resolveAccess("user-1")).resolves.toEqual(new Map(
      definitions.map((definition) => [definition.key, { status: "granted", via: "free" }] as const),
    ));
    await expect(service.resolveForUser("user-1")).resolves.toEqual(definitions.map((definition) => definition.key));
    await expect(service.consume("user-1", "ai.run", {
      idempotencyKey: "request-12345678",
    })).resolves.toEqual({ capabilityKey: "ai.run", consumption: "none" });
    expect(db.select).not.toHaveBeenCalled();
    expect(getCreditBalance).not.toHaveBeenCalled();
    expect(consumeCredits).not.toHaveBeenCalled();
  });
});
