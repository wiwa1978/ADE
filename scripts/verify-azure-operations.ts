import { paymentConfig } from "../apps/api/src/config/billing";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, writeFileSync } from "node:fs";
import postgres from "postgres";

const execute = promisify(execFile);
const env = (name: string) => { const value = process.env[name]?.trim(); if (!value) throw new Error(`Missing ${name}`); return value; };
async function az<T>(...args: string[]): Promise<T> {
  try {
    const { stdout } = await execute("az", [...args, "--only-show-errors", "--output", "json"], { maxBuffer: 8 * 1024 * 1024, timeout: 45 * 60_000 });
    return stdout.trim() ? JSON.parse(stdout) as T : undefined as T;
  } catch (error) {
    // Never log CLI arguments or raw Azure objects: they can contain deployment secrets.
    const detail = error as { code?: unknown; stderr?: string };
    if (args[0] === "monitor" && args[1] === "action-group" && args[2] === "test-notifications") {
      // This command contains only the already configured receiver, never a secret or payload.
      const diagnostic = (detail.stderr ?? "").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[operator email]").replace(/https?:\/\/\S+/g, "[Azure URL]").slice(0, 1200);
      throw new Error(`Azure test-notification failed: ${diagnostic}`);
    }
    const codes = detail.stderr?.match(/\b(?:AuthorizationFailed|ResourceNotFound|RestoreTargetAlreadyExists|OperationNotAllowed|InvalidParameterValue|ServerNotExist)\b/g) ?? [];
    throw new Error(`Azure ${args.slice(0, 3).join(" ")} failed (${String(detail.code)}; ${codes.join(",") || "inspect Azure activity log"})`);
  }
}
type App = { name: string; id: string; identity: { userAssignedIdentities?: Record<string, { principalId: string }> }; properties: { configuration: { ingress?: { allowInsecure?: boolean; fqdn?: string } }; template: { containers: Array<{ image: string; env?: Array<{ name: string; value?: string; secretRef?: string }> }> }; latestRevisionName: string; latestReadyRevisionName: string } };
type Server = { name: string; id: string; state: string; fullyQualifiedDomainName: string; backup: { backupRetentionDays: number; earliestRestoreDate?: string; geoRedundantBackup?: string }; location: string; tags?: Record<string, string> };
const group = env("AZURE_RESOURCE_GROUP_NAME");
const appName = env("APP_NAME");
const pgGroup = env("POSTGRES_FIREWALL_RESOURCE_GROUP_NAME");
const pgHost = env("POSTGRES_SERVER_FQDN");
const serverName = pgHost.split(".")[0]!;
const databaseName = env("POSTGRES_DATABASE_NAME");
const expectedSha = process.env.EXPECTED_RELEASE_SHA?.trim();
if (expectedSha && !/^[a-f0-9]{40}$/.test(expectedSha)) throw new Error("Invalid expected release SHA");
if (!/^[a-z0-9-]+$/.test(appName)) throw new Error("Invalid application name");
const results: Array<{ check: string; passed: boolean; detail?: string }> = [];
const check = (name: string, passed: boolean, detail?: string) => { results.push({ check: name, passed, ...(detail ? { detail } : {}) }); console.log(`${passed ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`); };
const output = "artifacts/operations";
mkdirSync(output, { recursive: true });
const startedAt = new Date();
const firewallName = `acceptance-${env("GITHUB_RUN_ID")}`;
let firewallCreated = false;
let restoredName: string | undefined;
function database(host: string, role: string, password: string) {
  if (!host.endsWith(".postgres.database.azure.com")) throw new Error("Expected an Azure PostgreSQL endpoint");
  return postgres({ host, database: databaseName, username: role, password, ssl: "require", max: 1, connect_timeout: 20, idle_timeout: 5 });
}
try {
  const source = await az<Server>("postgres", "flexible-server", "show", "-g", pgGroup, "-n", serverName);
  check("Azure backup retention configured", source.backup.backupRetentionDays >= 7, `${source.backup.backupRetentionDays} days; geo redundancy ${source.backup.geoRedundantBackup ?? "unknown"}`);
  const apps = await az<App[]>("containerapp", "list", "-g", group);
  for (const suffix of ["api", "web", "admin"]) {
    const app = apps.find(item => item.name === `${appName}-${suffix}`);
    if (!app) { check(`${suffix}: exists`, false); continue; }
    check(`${suffix}: HTTPS enforced`, app.properties.configuration.ingress?.allowInsecure === false);
    check(`${suffix}: latest revision ready`, Boolean(app.properties.latestRevisionName) && app.properties.latestRevisionName === app.properties.latestReadyRevisionName);
    const publicUrl = process.env[`PUBLIC_${suffix.toUpperCase()}_URL`]?.trim();
    const hostname = app.properties.configuration.ingress?.fqdn;
    const readinessUrl = publicUrl ? `${publicUrl.replace(/\/$/, "")}/ready` : hostname ? `https://${hostname}/ready` : undefined;
    if (readinessUrl) {
      try {
        const response = await fetch(readinessUrl, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
        check(`${suffix}: public readiness endpoint`, response.status === 200, `HTTP ${response.status}`);
        await response.body?.cancel();
      } catch {
        check(`${suffix}: public readiness endpoint`, false, "Readiness request failed or timed out");
      }
    } else {
      check(`${suffix}: public readiness endpoint`, false, "No public URL or ingress hostname configured");
    }
    if (app.properties.latestRevisionName) {
      const revision = await az<{ properties: { active?: boolean; runningState?: string; replicas?: number } }>("containerapp", "revision", "show", "-g", group, "-n", app.name, "--revision", app.properties.latestRevisionName);
      check(`${suffix}: latest revision active and running`, revision.properties.active === true && revision.properties.runningState === "Running", `${revision.properties.runningState ?? "unknown"}; ${revision.properties.replicas ?? 0} replicas`);
    }
    if (expectedSha) check(`${suffix}: expected release image`, app.properties.template.containers.every(container => container.image.includes(`:${expectedSha}-`)), app.properties.latestReadyRevisionName);
    const variables = new Map(app.properties.template.containers.flatMap(c => c.env ?? []).map(value => [value.name, value]));
    if (suffix === "api") {
      check("Admin MFA is required in production", variables.get("ADMIN_PORTAL_TOTP_REQUIRED")?.value === "true");
      check("Dodo remains sandbox-only", paymentConfig.environment === "test_mode" && !variables.has("DODO_PAYMENTS_ENVIRONMENT"));
      check("Proxy policy uses Azure's final forwarded hop", variables.get("TRUST_PROXY")?.value === "true" && [undefined, "1"].includes(variables.get("TRUSTED_PROXY_HOPS")?.value));
      const ref = variables.get("DATABASE_URL")?.secretRef;
      check("API database connection uses a secret reference", Boolean(ref));
      if (ref) {
        const secrets = await az<Array<{ name: string; value?: string }>>("containerapp", "secret", "list", "-g", group, "-n", app.name, "--show-values");
        const connection = secrets.find(secret => secret.name === ref)?.value;
        const url = connection ? new URL(connection) : null;
        check("API uses the configured runtime role and database", url?.hostname === pgHost && decodeURIComponent(url.username) === env("POSTGRES_RUNTIME_LOGIN") && decodeURIComponent(url.pathname.slice(1)) === databaseName);
      }
    }
    const identities = Object.values(app.identity?.userAssignedIdentities ?? {});
    check(`${suffix}: managed identity configured`, identities.length > 0);
    for (const identity of identities) {
      const roles = await az<Array<{ roleDefinitionName: string; scope: string }>>("role", "assignment", "list", "--assignee", identity.principalId, "--all", "--include-inherited");
      const safe = new Set(["AcrPull", "Storage Blob Data Contributor", "Cognitive Services User", "Cognitive Services OpenAI User", "Azure AI User", "Reader", "Monitoring Metrics Publisher"]);
      check(`${suffix}: no unexpected managed-identity roles`, roles.every(role => safe.has(role.roleDefinitionName)), roles.map(role => role.roleDefinitionName).join(", "));
      check(`${suffix}: data roles are resource scoped`, roles.filter(role => role.roleDefinitionName !== "AcrPull").every(role => /\/providers\/[^/]+\/[^/]+\/[^/]+/i.test(role.scope)));
    }
  }
  const accounts = await az<Array<{ name: string; allowBlobPublicAccess: boolean; allowSharedKeyAccess: boolean; enableHttpsTrafficOnly: boolean; minimumTlsVersion: string; tags?: Record<string, string> }>>("storage", "account", "list", "-g", group);
  for (const account of accounts.filter(account => account.tags?.purpose === "application-data")) {
    check("Storage rejects public blobs and shared keys", account.allowBlobPublicAccess === false && account.allowSharedKeyAccess === false);
    check("Storage requires HTTPS and TLS 1.2", account.enableHttpsTrafficOnly === true && account.minimumTlsVersion === "TLS1_2");
  }
  check("Application storage found", accounts.some(account => account.tags?.purpose === "application-data"));
  const actionGroup = await az<{ enabled: boolean; emailReceivers: Array<{ name: string; emailAddress: string; status?: string }> }>("monitor", "action-group", "show", "-g", group, "-n", `${appName}-production-operators`);
  check("Alert receiver configured and enabled", actionGroup.enabled && actionGroup.emailReceivers.some(receiver => receiver.emailAddress === env("AZURE_ALERT_OPERATOR_EMAIL") && receiver.status !== "Disabled"));
  if (process.argv.includes("--test-alert")) {
    try {
      const receiver = actionGroup.emailReceivers.find(receiver => receiver.emailAddress === env("AZURE_ALERT_OPERATOR_EMAIL"));
      if (!receiver) throw new Error("Configured alert receiver missing");
      const result = await az<{ state?: string; actionDetails?: Array<{ Status?: string; status?: string; SendTime?: string; sendTime?: string }> }>("monitor", "action-group", "test-notifications", "create", "--resource-group", group, "--action-group", `${appName}-production-operators`, "--alert-type", "logalertv2", "--add-action", "email", receiver.name, receiver.emailAddress, "usecommonalertschema");
      // Azure's REST contract uses PascalCase inside actionDetails. CLI versions
      // expose Complete or Completed for the outer completion state.
      const actions = result.actionDetails?.map(action => ({ status: action.Status ?? action.status, sentAt: action.SendTime ?? action.sendTime }));
      check("Azure test alert delivery accepted", ["Complete", "Completed"].includes(result.state ?? "") && Boolean(actions?.length) && actions!.every(action => ["Complete", "Completed", "Succeeded"].includes(action.status ?? "")), JSON.stringify({ state: result.state, actions }));
    } catch (error) { check("Azure test alert delivery accepted", false, error instanceof Error ? error.message : "Alert delivery failed"); }
  }
  const runnerIp = (await (await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(15_000) })).text()).trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(runnerIp)) throw new Error("Invalid runner address");
  await az("postgres", "flexible-server", "firewall-rule", "create", "-g", pgGroup, "--server-name", serverName, "--name", firewallName, "--start-ip-address", runnerIp, "--end-ip-address", runnerIp);
  firewallCreated = true;
  const runtime = database(pgHost, env("POSTGRES_RUNTIME_LOGIN"), env("POSTGRES_RUNTIME_PASSWORD"));
  try {
    const [role] = await runtime`select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls from pg_roles where rolname=current_user`;
    check("Runtime PostgreSQL role has no administrative powers", Boolean(role) && Object.values(role!).every(value => value === false));
    const [schema] = await runtime`select has_schema_privilege(current_user,'public','CREATE') as ddl, has_schema_privilege(current_user,'pgboss','CREATE') as queueddl, has_database_privilege(current_user,current_database(),'CREATE') as createdbobjects`;
    check("Runtime cannot create application, queue or database objects", !schema!.ddl && !schema!.queueddl && !schema!.createdbobjects);
    const [tables] = await runtime`select count(*)::int as total, count(*) filter(where has_table_privilege(current_user,c.oid,'TRUNCATE,TRIGGER') or pg_has_role(current_user,c.relowner,'MEMBER'))::int as privileged from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','pgboss') and c.relkind in ('r','p')`;
    check("Runtime cannot own, truncate or alter table triggers", tables!.total >= 40 && tables!.privileged === 0, `${tables!.total} tables inspected`);
    const [tls] = await runtime`select ssl from pg_stat_ssl where pid=pg_backend_pid()`;
    check("Database transport is encrypted", tls?.ssl === true);
    await runtime`select count(*) from "user"`;
    await runtime`select count(*) from subscription_payments`;
    check("Runtime can read application tables", true);
    const queueBacklog = await runtime`select name, state, count(*)::int as count from pgboss.job where left(name,10) <> '__pgboss__' group by name, state order by name,state`;
    writeFileSync(`${output}/job-queue-backlog.json`, JSON.stringify(queueBacklog, null, 2));
    // Bounded operator evidence: identifiers/status only, never full provider
    // payloads, customer contacts or credentials. Preserve the original rows.
    const webhookBacklog = await runtime`
      select id, provider, provider_event_id, event_type, payment_id,
        processing_status, retry_count, created_at, updated_at,
        split_part(error_details->>'message', chr(10) || 'params:', 1) as error_message,
        sanitized_payload->'data'->>'subscription_id' as subscription_id,
        sanitized_payload->'data'->>'product_id' as product_id,
        sanitized_payload->'data'->>'refund_id' as refund_id,
        sanitized_payload->'data'->'metadata'->>'userId' as metadata_user_id,
        exists(select 1 from "user" u where u.id::text = sanitized_payload->'data'->'metadata'->>'userId') as user_exists
      from payment_webhook_events
      where processing_status = 'dead_lettered'
        or (processing_status in ('failed','processing') and updated_at < now() - interval '30 minutes')
      order by created_at limit 100
    `;
    writeFileSync(`${output}/webhook-backlog.json`, JSON.stringify(webhookBacklog, null, 2));
    console.log(`Unresolved webhook evidence saved: ${webhookBacklog.length} rows (limit 100)`);
  } finally { await runtime.end(); }
  if (process.argv.includes("--check-monitor")) {
    const account = await az<{ id: string }>("account", "show");
    const rule = await az<{ properties: { enabled: boolean; criteria: { allOf: Array<{ query: string }> }; actions: { actionGroups: string[] } } }>("rest", "--method", "get", "--uri", `https://management.azure.com/subscriptions/${account.id}/resourceGroups/${group}/providers/Microsoft.Insights/scheduledQueryRules/${appName}-operational-health?api-version=2021-08-01`);
    check("Operational health alert enabled and routed", rule.properties.enabled && rule.properties.actions.actionGroups.some(id => id.toLowerCase().endsWith(`/actiongroups/${appName}-production-operators`)));
    const workspace = await az<{ customerId: string }>("monitor", "log-analytics", "workspace", "show", "-g", group, "-n", `${appName}-law`);
    const query = async (query: string) => await az<{ tables: Array<{ columns: Array<{ name: string }>; rows: unknown[][] }> }>("rest", "--method", "post", "--uri", `https://api.loganalytics.io/v1/workspaces/${workspace.customerId}/query`, "--resource", "https://api.loganalytics.io", "--headers", "Content-Type=application/json", "--body", JSON.stringify({ query, timespan: "PT30M" }));
    const healthQuery = `ContainerAppConsoleLogs_CL | where ContainerAppName_s == '${appName}-api' | extend record = parse_json(Log_s) | where tostring(record.event) == 'platform.operational_health' | top 1 by TimeGenerated desc | project TimeGenerated, healthy=tobool(record.healthy), checks=record.checks`;
    let latest: unknown[] | undefined;
    const heartbeatDeadline = Date.now() + 8 * 60_000;
    do {
      latest = (await query(healthQuery)).tables[0]?.rows[0];
      if (latest && Date.parse(String(latest[0])) > Date.now() - 20 * 60_000) break;
      if (Date.now() >= heartbeatDeadline) break;
      console.log("Waiting for the five-minute health job and Log Analytics ingestion");
      await new Promise(resolve => setTimeout(resolve, 45_000));
    } while (Date.now() < heartbeatDeadline);
    check("Recent operational heartbeat visible in Log Analytics", Boolean(latest && Date.parse(String(latest[0])) > Date.now() - 20 * 60_000), latest ? JSON.stringify(latest) : "No heartbeat in 30-minute window");
    const alertQuery = rule.properties.criteria.allOf[0]?.query;
    if (!alertQuery) throw new Error("Expected operational alert query");
    const evaluated = await query(alertQuery);
    check("Deployed operational alert query evaluates healthy", evaluated.tables[0]?.rows.length === 0);
  }
  if (process.argv.includes("--restore")) {
    // A restore creates a separate server. This name is generated here, never caller-controlled.
    const restoreName = `${appName}-restore-${env("GITHUB_RUN_ID")}`.slice(0, 63);
    if (restoreName === serverName || !/^[a-z][a-z0-9-]+-restore-\d+$/.test(restoreName)) throw new Error("Unsafe restore name");
    const existing = await az<Server[]>("postgres", "flexible-server", "list", "-g", group);
    if (existing.some(server => server.name === restoreName)) { throw new Error("Restore target already exists; refusing to reuse or delete it"); }
    restoredName = restoreName;
    const restoreStarted = Date.now();
    console.log("Starting isolated Azure point-in-time restore");
    const restored = await az<Server>("postgres", "flexible-server", "restore", "-g", group, "-n", restoredName, "--source-server", source.id, "--restore-time", startedAt.toISOString());
    check("Azure point-in-time restore provisioned", restored.state === "Ready");
    await az("postgres", "flexible-server", "firewall-rule", "create", "-g", group, "--server-name", restoredName, "--name", firewallName, "--start-ip-address", runnerIp, "--end-ip-address", runnerIp);
    const restoredDb = database(restored.fullyQualifiedDomainName, env("POSTGRES_RUNTIME_LOGIN"), env("POSTGRES_RUNTIME_PASSWORD"));
    try {
      const [counts] = await restoredDb`select (select count(*)::int from pg_tables where schemaname='public') as tables, (select count(*)::int from "user") as users, (select count(*)::int from subscription_payments) as invoices, (select count(*)::int from public.__drizzle_migrations) as migrations`;
      check("Restored database exposes application schema and receipts", counts!.tables >= 40 && counts!.migrations > 0, `${counts!.tables} tables; ${counts!.migrations} platform migrations`);
      const [queue] = await restoredDb`select (select count(*)::int from pgboss.version) as versions, (select count(*)::int from pgboss.job) as jobs, (select count(*)::int from pgboss.schedule) as schedules`;
      check("Native pg-boss schema, queue and schedules survive Azure restore", queue!.versions === 1, `${queue!.jobs} jobs; ${queue!.schedules} schedules`);
      const invalid = await restoredDb`select conname from pg_constraint where connamespace='public'::regnamespace and not convalidated`;
      check("Restored database constraints validated", invalid.length === 0);
      const [trigger] = await restoredDb`select count(*)::int as count from pg_trigger where tgrelid='public.user'::regclass and not tgisinternal and tgenabled <> 'D'`;
      check("Financial archive deletion trigger survives Azure restore", trigger!.count > 0);
      check("Restore elapsed time recorded", true, `${Math.ceil((Date.now()-restoreStarted)/1000)} seconds`);
    } finally { await restoredDb.end(); }
  }
} catch (error) {
  // Connection exceptions can contain passwords: log only known sanitized top-level failures.
  const message = error instanceof Error ? error.message : "Unknown failure";
  check("Operational rehearsal completed", false, /^(Azure |Missing |Expected |Invalid |Unsafe |Restore target)/.test(message) ? message : `Operation failed (${error instanceof Error ? error.name : "error"}); inspect scoped Azure activity`);
} finally {
  if (restoredName) {
    try { await az("postgres", "flexible-server", "delete", "-g", group, "-n", restoredName, "--yes"); check("Temporary restored server removed", true); }
    catch { check("Temporary restored server removed", false, `Manual cleanup required: ${group}/${restoredName}`); }
  }
  if (firewallCreated) {
    try { await az("postgres", "flexible-server", "firewall-rule", "delete", "-g", pgGroup, "--server-name", serverName, "--name", firewallName, "--yes"); check("Temporary source firewall rule removed", true); }
    catch { check("Temporary source firewall rule removed", false, firewallName); }
  }
  writeFileSync(`${output}/azure-operations.json`, JSON.stringify({ startedAt, completedAt: new Date(), commit: process.env.GITHUB_SHA, results }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, results.map(result => `- ${result.passed ? "PASS" : "FAIL"}: ${result.check}${result.detail ? ` — ${result.detail}` : ""}`).join("\n"));
}
if (results.some(result => !result.passed)) process.exitCode = 1;
