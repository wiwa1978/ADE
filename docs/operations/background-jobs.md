# Background jobs: pg-boss

PostgreSQL is the only queue infrastructure. **pg-boss owns scheduling, execution, retries, heartbeats, recovery and dead-letter storage** in its native `pgboss` schema. There is no application-owned execution table or custom queue engine.

Business transactions retain the durable `background_events` outbox. Its publisher uses pg-boss's official Drizzle transaction adapter to enqueue all event handlers atomically. Each event/handler pair gets a deterministic native job UUID, making repeated publication idempotent while that job remains retained. Existing email, privacy, billing and webhook services perform the business work.

## Runtime and deployment

Coolify's compose file includes a private, health-checked `worker` service using the
API image and the same environment and database network. The API alone does not
execute background jobs. Before refreshing independent DEV data, quarantine copied
production jobs and configure DEV-only integration credentials.

`bun run dev` starts the API, worker and both frontends. Start only the worker with `bun run dev:worker`. Production uses `bun --cwd apps/api src/worker.ts` (or `bun run --cwd apps/api start:worker`).

The worker shares API configuration. `WORKER_CONCURRENCY` defaults to 4 (range 1-32), **per registered queue, per worker replica**. This is not a global concurrency limit; size database pools and provider limits accordingly. Native cron schedules use real expressions and explicit timezones. All platform schedules are UTC; pg-boss's `missed: "once"` recovers the latest missed occurrence rather than replaying every missed interval.

`WORKER_HEALTH_PORT` defaults to 8788. Private `/health` and `/ready` endpoints verify the database and return 503 during shutdown. SIGTERM/SIGINT stop native workers gracefully; active handlers have up to 25 seconds to finish before the process's 30-second shutdown deadline. Interrupted jobs recover through pg-boss supervision.

Both Azure workflows reconcile a **separate worker container in the API Container App** using `scripts/configure-job-worker.ts`. It uses the API's immutable image, environment references and identities, private probes and at least one replica. Multiple replicas are supported by pg-boss. API and worker scale together; the same worker command can be deployed separately if independent scaling is needed.

```sh
az containerapp logs show --resource-group "$AZURE_RESOURCE_GROUP_NAME" \
  --name "$API_APP_NAME" --container worker --type console --tail 100
```

Logs include job/run identity and errors, without copying payloads. Operational activity records outcomes; failures to write that secondary activity are explicitly logged and do not repeat an otherwise successful business operation. Native pg-boss state remains the execution authority. Stored handler results retain only top-level numeric/boolean counters.

## Database privileges and migrations

Run **`bun run db:migrate` with `MIGRATION_DATABASE_URL`** before starting either runtime. This applies Drizzle migrations and pg-boss's native migrations. `scripts/migrate-job-queue.ts` requires the migration identity, waits for native background migrations and fails explicitly on failed migrations or a ten-minute timeout.

If startup reports **`pg-boss is not installed`**, the npm dependency is present but the connected database has no native queue schema. **`pg-boss database requires migrations`** means its schema version is out of date. Stop the development processes, set `MIGRATION_DATABASE_URL` to the migration-role URL for the same database used by `apps/api/.env`'s `DATABASE_URL`, run `bun run db:migrate` from the repository root, then restart `bun run dev`. `bun install` alone cannot initialize the database. Runtime startup intentionally never migrates it.

`.github/scripts/provision-postgres-roles.sql` grants the migration role ownership of `pgboss`, and the runtime role only schema usage and table DML/sequence access, including future default privileges. Runtime clients use `migrate:false`, `createSchema:false` and `reindex:false`. Queues use the common native partition, not per-queue DDL. Never give a running worker migration credentials or schema CREATE privileges. Owner-only maintenance such as reindexing belongs to controlled database maintenance.

For upgrades of an existing deployment, the app-release workflow supplies
`POSTGRES_RUNTIME_LOGIN` to `db:migrate`; after native migration, the migration
owner grants that role queue-schema usage, table DML, sequence access and default
privileges. This does not require runtime passwords or grant runtime DDL rights.
The release starts selected stopped Container Apps only after images, migrations
and the worker configuration have been updated.

Backups and restores must include **both `public` and `pgboss`**, including native schedules, instances and queue state. A full-database `pg_dump` includes both. Do not restore only application tables and assume queued work survived. After restoring, rerun role provisioning and migrations, then verify native queue state and worker readiness before opening writes.

## Admin operations

Operations opens on **Overview**. Each tab has one purpose; counters, queue matrices and filters are not repeated across unrelated views:

- **Overview:** a compact health strip and one work-type/status matrix. Nonzero counts drill into matching executions. Backlog bars distinguish ready from delayed work; empty queues remain quiet instead of displaying rows of zero-state buttons. Dead letters show current intervention needs; failed history remains labelled as historical evidence. Worker registrations, queue assignments and heartbeats are available in expandable diagnostics. A separate two-row matrix summarizes outbox publication and email delivery outcomes.
- **Work items:** only individual executions, with a work-type selector, state controls and pagination. Email rows show subject, recipient and delivery reference; privacy exports show the request reference and user ID. Associated business-record status is explicitly separate from execution state. Selecting a registered work type enables manual run-now. Native states are `created` (Queued), `retry` (Retry scheduled), `active` (Running), `completed`, `cancelled` and `failed`.
- **Schedules:** recurring cron jobs only, with timezone, next due time, last execution/result, run-now and history controls. Event-only handlers do not appear as schedules.
- **Activity, Event outbox, Email log, Billing drift:** their respective business records and context-specific filters. Event publication, job execution and provider delivery are different stages, not duplicate execution queues. Activity metrics appear only alongside the activity log.
- **Inspection:** readable execution/record summaries first, with timing and errors. Full payload, source event, correlation, native dead-letter lineage and result metadata remain behind expandable technical details.

Filter by queue/status and page history. `platform-dead-letter` holds native dead-letter copies: their state is normally **`created`**, while the exhausted original stays **`failed`**. These are failure evidence and pending intervention, not two active executions.

Open **Admin > Operations > Overview** and select a work type or status count to inspect its items. Overview counts include all retained items, independent of pagination and filters. Tab navigation and filters are URL-backed, including browser back/forward; clearing a log's filters keeps that tab and leaves unrelated filters intact. Email/export context is read in batches from existing business records, not duplicated into a new job store. Summaries never include email bodies, download tokens or export storage credentials. Missing source records remain inspectable. Business events not yet materialized remain visible under **Event outbox**.

Run-now queues a manual job. Redrive of a failed original or its ready dead-letter copy uses **native pg-boss redrive**, moving that copy back to its original queue while preserving original failure evidence. It returns `{affected,jobId:null}` because native redrive returns a count, not a new ID. Completed/cancelled runs can be rerun with a new native job ID. Cancel applies only to `created`/`retry`, never an active attempt.

Endpoints retain admin authentication/authorization, request/rate limits, `ADMIN_SECRET` mutation confirmation, audit recording and impersonation restrictions. Missing live workers and ready dead letters produce prominent operator warnings. Dead-letter rows show their source retry count rather than implying that an unexecuted copy has exhausted its own attempts.

Unavailable sections (jobs, outbox, email, activity and billing drift) are explicitly displayed as unknown state, not healthy empty lists or zero failure counts. Failed section loads are logged while other sections remain usable.

Read endpoints: `/admin/operations/jobs`, `/job-queue-stats`, `/job-runs`, `/job-runs/:runId` under the same operations prefix. Listing accepts `jobKey`, `status`, `limit`, `offset`. Mutations: `POST /admin/operations/jobs/:jobKey/run` with `{secret,payload}`, and `POST /admin/operations/job-runs/:runId/redrive` or `/cancel` with `{secret}`. Shared contracts and OpenAPI describe native responses.

## Retries, durability and retention

Native retries use exponential backoff starting at 15 seconds, capped at one hour (with pg-boss jitter). Default platform limits are five total attempts, three for operational health. Expiration is 900 seconds with 60-second native heartbeats. pg-boss supervises expired/missing-heartbeat attempts and fences stale attempt settlement.

Pending jobs expire after **90 days**. Terminal execution evidence is retained for **30 days**; ready dead-letter copies and their terminal evidence have **90-day** retention. Monitor old pending and dead-letter work before it expires. Dedupe is consequently finite: replaying an outbox event after native job retention can execute it again.

Execution is **at least once**, not an atomic transaction with external providers. Email uses the durable delivery ID as provider idempotency key and skips sent deliveries. Billing/webhook handlers retain business admission/dedupe protections. Privacy generation skips ready/downloaded exports, retries failed uploads and uses attempt-specific blob keys so a losing attempt cannot delete a winning export. Module handlers must be idempotent and honor their abort signal. Check provider/business evidence before redriving financial work.

## Email management

Administrators can open **Email management** (`/admin/emails`) to edit the
verification, password-reset and magic-link templates. The **Shared layout** tab
controls the brand name, optional public HTTPS logo, button color and footer.
Template subjects, headings, bodies and button labels accept plain text and the
variables `{{appName}}` and `{{name}}`. HTML and custom action URLs are not
supported; authentication links remain application-controlled.

Preview drafts with sample data before saving. Saving and sending tests require
the admin action secret, in addition to the existing admin-portal access and
TOTP rules. Mutations are blocked during impersonation. Tests use saved settings,
contain no authentication tokens, and go only to the signed-in administrator.

Apply migration `0045_email_template_management` before deploying the updated
API, admin and worker. Overrides persist in `email_template_settings`; defaults
need no seed rows. Revision checks reject stale/concurrent saves; reload saved
settings before retrying. Edits affect future emails only: queued and historical
messages retain their original rendered HTML and text. Sender configuration is
unchanged and still comes from the runtime environment.

**Mail logs** supports recipient/subject search, status filters, pagination and
read-only snapshots. `sent` means accepted by the provider, not confirmed inbox
delivery. Snapshot previews redact links and block remote images inside a
sandbox. Preview access, updates and test sends are audited. Terminal delivery
records retain the existing 30-day cleanup policy.

Authentication defers template lookup and queuing until its transaction commits
using Better Auth's after-transaction hook, avoiding nested connection waits.
The existing outbox and pg-boss worker still handle delivery and retries; keep
the worker running and configure the email provider to send queued messages.

To add a template, extend `emailTemplateKeySchema` in contracts and
`emailTemplateDefinitions` in `apps/api/src/modules/email/template-service.ts`.
Render with `services.emailTemplateService.render(key, data)` and pass the result
to `services.emailModule.sendTemplate({ to, ...rendered })` to reuse branding,
overrides, the plain-text alternative and durable delivery.

## Contributing module jobs

Expose `jobs: readonly PlatformJobDefinition[]` through `@platform/module-contracts`. Definitions supply a unique pg-boss-compatible key, name/description, triggers, `maxAttempts`, `expireInSeconds`, `heartbeatSeconds` (at least 10) and `handler(payload,{runId,signal})`. Both API and worker compose the same registry; invalid definitions fail startup. `platform-dead-letter` and the `__pgboss__` prefix are reserved.

Hourly UTC example: `{type:"cron",expression:"13 * * * *",timezone:"UTC"}`. Event triggers use `{type:"event",eventName:"product/work.requested"}`; manual triggers use `{type:"manual"}`. Publish domain events in the existing business transaction. Validate handler payloads and throw on retryable failures.

## One-time cutover

Do not run the previous executor and pg-boss workers concurrently.

1. Back up the full database. Establish a maintenance/write freeze, stop the previous API's outbox publication and schedules/invocations, drain work and record unresolved provider/business operations. Keep the old API stopped through migration: the dispatch-column rename is not compatible with its SQL.
2. Provision the separate database identities and run `bun run db:migrate`. Drizzle migration `0042_pg_boss_cutover` only requeues published/in-flight email and unexpired privacy-export events whose business records prove they are unfinished. The following migration renames the outbox dispatch column without losing existing values. Native pg-boss creates its own schema. No custom execution-table migration is required.
3. Deploy the updated API, admin and worker together before lifting the write freeze. Verify readiness, native schedules/instances, decreasing outbox/pending backlog and successful emails/exports. Reconcile unresolved billing/provider evidence.
4. Verify manual run, deliberate failure and native dead-letter redrive in Admin Operations. Revoke previous workflow-provider credentials after cutover is confirmed.

Historical migrations and the upstream foundation manifest remain immutable; the unrelated old generic scheduler tables from migration 0016 are not used. `background_events.dispatch_id` (API field `dispatchId`) stores the first native job UUID; each job's envelope carries `sourceEventId`. Deploy the updated API/admin together after applying the dispatch-column rename.

Prefer forward fixes. Never restart a previous scheduler while pg-boss workers are active. Any image rollback must reconcile API and worker to the same reviewed image and preserve both migration histories and native queue evidence.
