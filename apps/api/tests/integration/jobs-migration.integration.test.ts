import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openTestDatabase, requireTestDatabaseUrl } from "../support/database";
import { grantJobQueueAccess } from "../../../../scripts/migrate-job-queue";

let database: ReturnType<typeof openTestDatabase>;
beforeAll(() => { database = openTestDatabase(); });
afterAll(async () => { await database.sql.end(); });

it("upgrades runtime queue grants without granting schema DDL and covers future tables and sequences", async () => {
  const role = `queue_runtime_${crypto.randomUUID().replaceAll("-", "")}`;
  const table = `grants_${crypto.randomUUID().replaceAll("-", "")}`;
  const sql = database.sql;
  await sql`create role ${sql(role)} nologin`;
  try {
    await grantJobQueueAccess(requireTestDatabaseUrl(), role);
    await grantJobQueueAccess(requireTestDatabaseUrl(), role);
    expect((await sql`select has_schema_privilege(${role}, 'pgboss', 'USAGE') as usage,
      has_schema_privilege(${role}, 'pgboss', 'CREATE') as ddl,
      has_table_privilege(${role}, 'pgboss.queue', 'SELECT,INSERT,UPDATE,DELETE') as dml`)[0])
      .toMatchObject({ usage: true, ddl: false, dml: true });
    await sql`create table pgboss.${sql(table)} (id bigserial primary key)`;
    await sql.begin(async (tx) => {
      await tx`set local role ${tx(role)}`;
      await tx`insert into pgboss.${tx(table)} default values`;
      expect(await tx`select id from pgboss.${tx(table)}`).toHaveLength(1);
    });
  } finally {
    await sql`drop table if exists pgboss.${sql(table)}`;
    await sql`drop owned by ${sql(role)}`;
    await sql`drop role ${sql(role)}`;
  }
});

it("renames the previous dispatch column without losing IDs or changing outbox state", async () => {
  const schema = `dispatch_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
  const migration = readFileSync(new URL("../../../../packages/platform-db/drizzle/0043_neutral_outbox_dispatch.sql", import.meta.url), "utf8");
  await database.sql.begin(async (tx) => {
    await tx.unsafe(`create schema "${schema}"; set local search_path to "${schema}"`);
    await tx.unsafe("create table background_events (id uuid primary key, inngest_event_id text, status text)");
    const id = crypto.randomUUID(), pendingId = crypto.randomUUID(), dispatchId = crypto.randomUUID();
    await tx`insert into background_events values (${id}, ${dispatchId}, 'published'), (${pendingId}, null, 'pending')`;
    await tx.unsafe(migration);
    expect((await tx`select dispatch_id, status from background_events where id = ${id}`)[0]).toMatchObject({
      dispatch_id: dispatchId, status: "published",
    });
    expect((await tx`select dispatch_id, status from background_events where id = ${pendingId}`)[0]).toMatchObject({
      dispatch_id: null, status: "pending",
    });
    expect(await tx`select column_name from information_schema.columns where table_schema = ${schema} and table_name = 'background_events' and column_name = 'inngest_event_id'`).toHaveLength(0);
    await tx.unsafe(`drop schema "${schema}" cascade`);
  });
});

it("recovers only provably unfinished outbox work without creating a custom execution schema", async () => {
  const schema = `jobs_upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
  const migration = readFileSync(new URL("../../../../packages/platform-db/drizzle/0042_pg_boss_cutover.sql", import.meta.url), "utf8");
  await database.sql.begin(async (tx) => {
    await tx.unsafe(`create schema "${schema}"; set local search_path to "${schema}"`);
    await tx.unsafe(`
      create table background_events (like public.background_events including defaults including constraints including indexes);
      create table email_deliveries (like public.email_deliveries including defaults);
      create table user_data_export_request (like public.user_data_export_request including defaults);
    `);
    const unsentId = crypto.randomUUID(), sentId = crypto.randomUUID();
    await tx`insert into email_deliveries (id, "to", subject, html, status) values
      (${unsentId}, 'unsent@example.test', 'Cutover', 'Test', 'sending'),
      (${sentId}, 'sent@example.test', 'Cutover', 'Test', 'sent')`;
    const privacyId = crypto.randomUUID(), expiredPrivacyId = crypto.randomUUID();
    await tx`insert into user_data_export_request (id, user_id, status, expires_at) values
      (${privacyId}, ${crypto.randomUUID()}, 'failed', now() + interval '1 day'),
      (${expiredPrivacyId}, ${crypto.randomUUID()}, 'failed', now() - interval '1 day')`;
    const unfinishedEmailEvent = crypto.randomUUID(), completedEmailEvent = crypto.randomUUID();
    const failedPrivacyEvent = crypto.randomUUID(), expiredPrivacyEvent = crypto.randomUUID();
    await tx`insert into background_events (id, event_name, payload, dedupe_key, status, locked_at, locked_by) values
      (${unfinishedEmailEvent}, 'platform/email.delivery.requested', ${JSON.stringify({ deliveryId: unsentId })}::jsonb, ${unfinishedEmailEvent}, 'publishing', now(), 'old-publisher'),
      (${completedEmailEvent}, 'platform/email.delivery.requested', ${JSON.stringify({ deliveryId: sentId })}::jsonb, ${completedEmailEvent}, 'published', null, null),
      (${failedPrivacyEvent}, 'platform/privacy.export.requested', ${JSON.stringify({ exportId: privacyId })}::jsonb, ${failedPrivacyEvent}, 'published', null, null),
      (${expiredPrivacyEvent}, 'platform/privacy.export.requested', ${JSON.stringify({ exportId: expiredPrivacyId })}::jsonb, ${expiredPrivacyEvent}, 'published', null, null)`;
    for (const statement of migration.replaceAll("public", schema).split("--> statement-breakpoint")) {
      if (statement.trim()) await tx.unsafe(statement);
    }
    expect(await tx`select table_name from information_schema.tables where table_schema = ${schema} and table_name = 'job_runs'`).toHaveLength(0);
    const events = await tx`select id, status, locked_at, locked_by from background_events`;
    const byId = new Map(events.map((event) => [event.id, event]));
    expect(byId.get(unfinishedEmailEvent)).toMatchObject({ status: "pending", locked_at: null, locked_by: null });
    expect(byId.get(completedEmailEvent)).toMatchObject({ status: "published" });
    expect(byId.get(failedPrivacyEvent)).toMatchObject({ status: "pending" });
    expect(byId.get(expiredPrivacyEvent)).toMatchObject({ status: "published" });
    await tx.unsafe(`drop schema "${schema}" cascade`);
  });
});
