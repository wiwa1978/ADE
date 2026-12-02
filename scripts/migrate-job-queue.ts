import { pathToFileURL } from "node:url";
import { PgBoss } from "pg-boss";
import postgres from "postgres";
import { redactString } from "../apps/api/src/observability/redaction";

export async function grantJobQueueAccess(connectionString: string, runtimeRole: string) {
  if (!runtimeRole.trim()) throw new Error("POSTGRES_RUNTIME_LOGIN must not be empty when granting queue access");
  const sql = postgres(connectionString, { max: 1 });
  try {
    await sql.begin(async (tx) => {
      await tx`grant usage on schema pgboss to ${tx(runtimeRole)}`;
      await tx`grant select, insert, update, delete on all tables in schema pgboss to ${tx(runtimeRole)}`;
      await tx`grant usage, select on all sequences in schema pgboss to ${tx(runtimeRole)}`;
      await tx`alter default privileges in schema pgboss grant select, insert, update, delete on tables to ${tx(runtimeRole)}`;
      await tx`alter default privileges in schema pgboss grant usage, select on sequences to ${tx(runtimeRole)}`;
    });
    console.info("pg-boss runtime grants are current");
  } finally {
    await sql.end();
  }
}

export async function migrateJobQueue(connectionString: string) {
  const boss = new PgBoss({
    connectionString, schema: "pgboss", max: 2,
    schedule: false, supervise: false, registerInstance: false, reindex: false,
  });
  boss.on("error", (error) => console.error(redactString(error.message)));
  try {
    await boss.start();
    const deadline = Date.now() + 10 * 60_000;
    while ((await boss.getBamEntries()).some((entry) => entry.status === "pending" || entry.status === "in_progress")) {
      if (Date.now() > deadline) throw new Error("pg-boss background migration exceeded 10 minutes; inspect migration status before retrying");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    const failed = (await boss.getBamEntries()).filter((entry) => entry.status === "failed");
    if (failed.length) throw new Error("pg-boss background migration failed; inspect pg-boss migration status");
    console.info("pg-boss schema is current");
  } finally {
    await boss.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required for pg-boss migrations");
  await migrateJobQueue(connectionString);
  if (process.env.POSTGRES_RUNTIME_LOGIN !== undefined) {
    await grantJobQueueAccess(connectionString, process.env.POSTGRES_RUNTIME_LOGIN);
  }
}
