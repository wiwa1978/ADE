import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { user } from "@platform/platform-db";
import { createFixtureUser, openTestDatabase } from "../support/database";

describe("PostgreSQL user date and time preferences", () => {
  let database: ReturnType<typeof openTestDatabase>;
  const ids: string[] = [];
  beforeAll(() => { database = openTestDatabase(); });
  afterAll(async () => {
    if (ids.length) await database.db.delete(user).where(inArray(user.id, ids));
    await database.sql.end();
  });
  it("defaults accounts to day-first dates and a 24-hour clock", async () => {
    const record = await createFixtureUser(database.db, "date-defaults");
    ids.push(record.id);
    expect(record).toMatchObject({ dateFormat: "dd/MM/yyyy", timeFormat: "24h" });
  });
  it("retains separate user preferences through unrelated profile updates", async () => {
    const first = await createFixtureUser(database.db, "date-first");
    const second = await createFixtureUser(database.db, "date-second");
    ids.push(first.id, second.id);
    await database.db.update(user).set({ dateFormat: "MM/dd/yyyy", timeFormat: "12h" }).where(eq(user.id, first.id));
    await database.db.update(user).set({ name: "Updated display name" }).where(eq(user.id, first.id));
    const rows = await database.db.select().from(user).where(inArray(user.id, [first.id, second.id]));
    expect(rows.find((record) => record.id === first.id)).toMatchObject({ dateFormat: "MM/dd/yyyy", timeFormat: "12h" });
    expect(rows.find((record) => record.id === second.id)).toMatchObject({ dateFormat: "dd/MM/yyyy", timeFormat: "24h" });
  });
  it("also enforces valid, non-null formats at the database boundary", async () => {
    const record = await createFixtureUser(database.db, "date-validation");
    ids.push(record.id);
    await expect(database.sql`update "user" set date_format = 'arbitrary' where id = ${record.id}`).rejects.toMatchObject({ code: "23514" });
    await expect(database.sql`update "user" set time_format = '25h' where id = ${record.id}`).rejects.toMatchObject({ code: "23514" });
    await expect(database.sql`update "user" set date_format = null where id = ${record.id}`).rejects.toMatchObject({ code: "23502" });
  });
});
