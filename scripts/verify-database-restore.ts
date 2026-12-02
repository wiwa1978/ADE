import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { requireTestDatabaseUrl } from "../apps/api/tests/support/database";

const url = new URL(requireTestDatabaseUrl());
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Restore rehearsal requires a local disposable test database");
const restoredName = `restore_${crypto.randomUUID().replaceAll("-", "")}_test`;
const sourceName = decodeURIComponent(url.pathname.slice(1));
const container = process.env.POSTGRES_CONTAINER_ID;
if (container && !/^[a-zA-Z0-9_-]+$/.test(container)) throw new Error("Invalid PostgreSQL container ID");
const execute = promisify(execFile);
const source = postgres(url.toString(), { max: 1 });
const restoreUrl = new URL(url); restoreUrl.pathname = `/${restoredName}`;
const restored = postgres(restoreUrl.toString(), { max: 1 });
const archivePath = `/tmp/${restoredName}.dump`;
const proofQueue = `restore-proof-${crypto.randomUUID()}`;
const boss = new PgBoss({
  connectionString: url.toString(), migrate: false, createSchema: false,
  schedule: false, supervise: false, registerInstance: false, reindex: false,
});
boss.on("error", () => console.error("Native queue backup proof failed"));
const command = async (tool: string, args: string[]) => {
  // All operations are restricted to the local test database. The archive stays
  // inside PostgreSQL's CI container, or in the local temp directory.
  await execute(container ? "docker" : join(process.env.PG_BIN_DIR ?? "", tool), container
    ? ["exec", container, tool, "--username", decodeURIComponent(url.username), ...args]
    : ["--host", url.hostname, "--port", url.port || "5432", "--username", decodeURIComponent(url.username), ...args],
  { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, timeout: 60_000, maxBuffer: 1024 * 1024 });
};
async function inventory(db: ReturnType<typeof postgres>) {
  const tables = await db<{ table_schema: string; table_name: string }[]>`select table_schema, table_name from information_schema.tables where table_schema in ('public', 'pgboss') and table_type = 'BASE TABLE' order by table_schema, table_name`;
  const counts: Record<string, { count: number; checksum: string }> = {};
  for (const table of tables) {
    const [row] = await db`select count(*)::integer as count, md5(coalesce(string_agg(row_to_json(t)::text, '' order by row_to_json(t)::text), '')) as checksum from ${db(`${table.table_schema}.${table.table_name}`)} t`;
    counts[`${table.table_schema}.${table.table_name}`] = { count: row!.count, checksum: row!.checksum };
  }
  return counts;
}
let created = false;
let proofCreated = false;
try {
  await boss.start();
  await boss.createQueue(proofQueue);
  proofCreated = true;
  const proofId = await boss.send(proofQueue, { backupProof: true }, { startAfter: new Date(Date.now() + 3_600_000) });
  if (!proofId) throw new Error("Could not enqueue native backup proof");
  const before = await inventory(source);
  if (!before["pgboss.job"] || !before["pgboss.schedule"]) throw new Error("Native pg-boss schema is missing from the backup source");
  await command("pg_dump", ["--format=custom", "--no-owner", "--file", archivePath, "--dbname", sourceName]);
  await source`create database ${source(restoredName)}`; created = true;
  await command("pg_restore", ["--exit-on-error", "--no-owner", "--dbname", restoredName, archivePath]);
  const after = await inventory(restored);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Restored table counts or contents differ from the source backup");
  const [queued] = await restored`select state, data from pgboss.job where name = ${proofQueue} and id = ${proofId}`;
  if (queued?.state !== "created" || queued.data?.backupProof !== true) throw new Error("Pending native job did not survive restore");
  // Prove that custom SQL survived the backup, beyond mere table existence.
  const id = crypto.randomUUID();
  await restored`insert into "user" (id, name, email, email_verified) values (${id}, 'Restore fixture', ${`${id}@example.test`}, true)`;
  await restored`insert into account_closure (user_id) values (${id})`;
  await restored`delete from "user" where id = ${id}`;
  const [receipt] = await restored`select billing_archive from account_closure where user_id = ${id}`;
  if (!Array.isArray(receipt?.billing_archive?.payments)) throw new Error("The restored account-closure trigger did not run");
  console.log(`Backup restored and verified: ${Object.keys(after).length} tables, row counts, data checksums and financial archive trigger`);
} finally {
  if (proofCreated) await boss.deleteQueue(proofQueue);
  await boss.stop();
  await restored.end();
  if (created) await source`drop database ${source(restoredName)} with (force)`;
  await source.end();
  if (container) await execute("docker", ["exec", container, "rm", "-f", archivePath]);
  else { const { rm } = await import("node:fs/promises"); await rm(archivePath, { force: true }); }
}
