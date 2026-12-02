import "../support/mock-billing-catalog";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import {
  accountClosures,
  auditEntries,
  creditTransactions,
  user,
  userCredits,
  userSubscriptions,
} from "@platform/platform-db";
import { createAdminService } from "../../src/modules/admin/service";
import { createCapabilityService } from "../../src/modules/billing/capability-service";
import { createMeteredOperationService } from "../../src/modules/billing/metered-operations";
import { compileProductBilling } from "../../src/composition/billing-config";
import { createFixtureUser, openTestDatabase } from "../support/database";

let database: ReturnType<typeof openTestDatabase>;
const users: string[] = [];
beforeAll(() => {
  database = openTestDatabase();
});
afterEach(async () => {
  for (const id of users.splice(0)) {
    await database.db.delete(auditEntries).where(eq(auditEntries.targetId, id));
    await database.db.delete(user).where(eq(user.id, id));
    await database.db
      .delete(accountClosures)
      .where(eq(accountClosures.userId, id));
  }
});
afterAll(async () => {
  await database.sql.end();
});
async function fixture() {
  const record = await createFixtureUser(database.db, "full-access", {
    role: "admin",
  });
  users.push(record.id);
  const admin = createAdminService({ db: database.db });
  const context = {
    actorId: record.id,
    requestId: "access-test",
    ip: null,
    userAgent: null,
    metadata: undefined,
  };
  return {
    record,
    admin,
    context,
    set: (enabled: boolean) =>
      admin.setFullProductAccess(record.id, enabled, context),
  };
}
function capabilities(mode: "subscriptions" | "transactions" | "credits") {
  const policy = compileProductBilling(
    {
      version: 1,
      enabled: true,
      mode,
      maxCredits: 100,
      features: {
        report: { name: "Report", credits: 2 },
        future: { name: "Future feature", credits: 3 },
      },
      subscriptions: {
        Pro: {
          price: 100,
          currency: "EUR",
          interval: "month",
          includes: ["report"],
        },
      },
      transactions: {
        report: {
          name: "Report",
          price: 100,
          currency: "EUR",
          includes: ["report"],
        },
      },
      creditPackages: { starter: { credits: 5, price: 100, currency: "EUR" } },
    },
    ["report", "future"].map((key) => ({ key, endpoints: [`POST /${key}`] })),
  );
  return createCapabilityService({
    db: database.db,
    definitions: policy.catalog.capabilities,
    consumeCredits: vi.fn(),
    getCreditBalance: async (id, tx = database.db) => ({
      balance:
        (
          await tx.query.userCredits.findFirst({
            where: eq(userCredits.userId, id),
          })
        )?.balance ?? "0",
    }),
  });
}

describe("per-user full product access", () => {
  it.each(["subscriptions", "transactions", "credits"] as const)(
    "grants all features and revokes immediately in %s mode",
    async (mode) => {
      const f = await fixture();
      const service = capabilities(mode);
      expect(f.record.fullProductAccess).toBe(false);
      expect(await service.resolveGrantedForUser(f.record.id)).toEqual([]); // Admin role alone grants nothing.
      await f.set(true);
      expect(await service.resolveGrantedForUser(f.record.id)).toEqual([
        "report",
        "future",
      ]);
      expect((await service.resolveAccess(f.record.id)).get("report")).toEqual({
        status: "granted",
        via: "full_product_access",
      });
      expect(
        await service.consume(f.record.id, "report", {
          idempotencyKey: "no-charge",
        }),
      ).toEqual({ capabilityKey: "report", consumption: "none" });
      await createMeteredOperationService({
        db: database.db,
        capabilities: service,
      }).execute(
        {
          userId: f.record.id,
          key: "operation",
          capability: "report",
          request: {},
        },
        async (tx) => {
          await tx
            .update(user)
            .set({ name: "Test complete" })
            .where(eq(user.id, f.record.id));
          return { done: true };
        },
      );
      expect(
        await database.db.query.creditTransactions.findMany({
          where: eq(creditTransactions.userId, f.record.id),
        }),
      ).toHaveLength(0);
      expect(
        await database.db.query.userSubscriptions.findMany({
          where: eq(userSubscriptions.userId, f.record.id),
        }),
      ).toHaveLength(0);
      const stranger = await createFixtureUser(database.db, "no-grant");
      users.push(stranger.id);
      expect(await service.resolveGrantedForUser(stranger.id)).toEqual([]);
      await f.set(false);
      expect(await service.resolveGrantedForUser(f.record.id)).toEqual([]);
      const audit = await database.db.query.auditEntries.findMany({
        where: eq(auditEntries.targetId, f.record.id),
        orderBy: auditEntries.createdAt,
      });
      expect(audit.map((entry) => entry.after)).toEqual([
        { fullProductAccess: true },
        { fullProductAccess: false },
      ]);
      expect(
        audit.every(
          (entry) =>
            entry.actorId === f.record.id && entry.requestId === "access-test",
        ),
      ).toBe(true);
    },
  );

  it("resumes normal credit deductions after revocation without modifying the wallet", async () => {
    const f = await fixture();
    const service = capabilities("credits");
    await database.db
      .insert(userCredits)
      .values({ userId: f.record.id, balance: "5" });
    await f.set(true);
    const operations = createMeteredOperationService({
      db: database.db,
      capabilities: service,
    });
    const run = (key: string) =>
      operations.execute(
        { userId: f.record.id, key, capability: "report", request: {} },
        async () => ({ done: true }),
      );
    await run("free");
    expect(
      (
        await database.db.query.userCredits.findFirst({
          where: eq(userCredits.userId, f.record.id),
        })
      )?.balance,
    ).toBe("5.00");
    await f.set(false);
    await run("paid");
    expect(
      (
        await database.db.query.userCredits.findFirst({
          where: eq(userCredits.userId, f.record.id),
        })
      )?.balance,
    ).toBe("3.00");
    expect(
      await database.db.query.creditTransactions.findMany({
        where: eq(creditTransactions.userId, f.record.id),
      }),
    ).toHaveLength(1);
  });

  it("rolls back access if its audit entry cannot be saved", async () => {
    const f = await fixture();
    // The actor foreign key deliberately fails after the flag update, within the same transaction.
    await expect(
      f.admin.setFullProductAccess(f.record.id, true, {
        ...f.context,
        actorId: crypto.randomUUID(),
      }),
    ).rejects.toThrow("audit failed");
    expect(
      (
        await database.db.query.user.findFirst({
          where: eq(user.id, f.record.id),
        })
      )?.fullProductAccess,
    ).toBe(false);
    expect(
      await database.db.query.auditEntries.findMany({
        where: eq(auditEntries.targetId, f.record.id),
      }),
    ).toHaveLength(0);
  });

  it("is idempotent and refuses a closing or missing account", async () => {
    const f = await fixture();
    await Promise.all([f.set(true), f.set(true)]);
    expect(
      await database.db.query.auditEntries.findMany({
        where: eq(auditEntries.targetId, f.record.id),
      }),
    ).toHaveLength(1);
    expect((await f.admin.getUserById(f.record.id))?.fullProductAccess).toBe(
      true,
    );
    expect(
      (await f.admin.getUsers(10, 0, f.record.email)).users[0]
        ?.fullProductAccess,
    ).toBe(true);
    expect(
      await f.admin.setFullProductAccess(crypto.randomUUID(), true, f.context),
    ).toEqual({ status: "not_found" });
    await database.db
      .insert(accountClosures)
      .values({ userId: f.record.id, status: "closing", billingArchive: {} });
    expect(await f.set(false)).toEqual({ status: "account_closing" });
    await expect(
      createMeteredOperationService({
        db: database.db,
        capabilities: capabilities("credits"),
      }).execute(
        {
          userId: f.record.id,
          key: "closed",
          capability: "report",
          request: {},
        },
        async () => ({}),
      ),
    ).rejects.toThrow("Account closure");
  });
});
