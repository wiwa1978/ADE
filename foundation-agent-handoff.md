# Foundation changes: implementation handoff for another repository

## How to use this document

Give this document and access to the corresponding source files to the coding
agent working in the destination repository. This is an implementation guide,
not a request to copy an entire single-tenant repository over a multitenant one.

**Agent objective:** port the pg-boss background-processing architecture, admin
Operations experience, shared appearance system, and account date/time
preferences described below. Preserve the destination's product features,
authorization, tenant boundaries, and migration history.

This describes the source working tree, including new files that may not yet be
committed. Do not assume a checkout of the source's current commit contains every
change. Obtain a complete reviewed source snapshot, including new files and
deletions, but never copy local `.env` files, credentials, database dumps,
`node_modules`, or build output.

Further source documentation:

- [Worker philosophy and UI tour](worker-description.md)
- [pg-boss technical runbook and cutover](docs/operations/background-jobs.md)
- [Account and appearance behavior](README.md#appearance)
- [Earlier, separate boilerplate hardening pass](docs/reviews/agent-handoff-summary.md)

## 1. What changed

| Area | Previous approach | Current approach |
| --- | --- | --- |
| Background execution | Inngest; an intermediate custom executor was also explored | Dedicated worker using native pg-boss queues and schedules in PostgreSQL |
| Durable business events | Transactional `background_events` outbox | Retained; publishes native jobs atomically |
| Execution state | External workflow state or proposed custom run tables | Native `pgboss` execution, retries, heartbeats, dead letters and history |
| Operations UI | Repeated cards and overlapping information | Purpose-specific tabs, one queue matrix, individual work items and worker diagnostics |
| Appearance | Separate app-local light/dark providers | Shared provider, independent display mode and 18 color families |
| Date/time display | Ad-hoc/browser/US formatting | Shared formatter with persisted account date order and clock preferences |

The custom execution engine is **not** the architecture to reproduce. Do not add
an application-owned `job_runs` table, lease-claim loop, retry engine, or scheduler
alongside pg-boss.

## 2. pg-boss architecture

### Execution flow and ownership

```text
Business transaction
  -> save business record + background_events row
  -> outbox publisher atomically enqueues native pg-boss job(s)
  -> separate worker executes the existing business service
  -> pg-boss records execution state, retries and dead letters
  -> admin reads native execution state + linked business records
```

Outbox publication, job execution, and email/provider delivery are distinct
stages. An event marked `published` does not prove an email was sent.

- PostgreSQL is the only queue infrastructure.
- The API is a producer and control plane, not the background worker.
- The worker owns execution, supervision, native instance registration and cron
  scheduling. Multiple replicas can participate.
- Both runtimes compose the same code-defined job registry.
- Use the official pg-boss Drizzle transaction adapter. The publisher creates
  jobs and updates outbox state transactionally.
- A deterministic job UUID per event/handler prevents repeated publication from
  creating duplicate retained jobs. This is finite deduplication, not a permanent
  exactly-once guarantee.
- Handlers validate payloads, honor cancellation signals where supported, and
  retain business/provider idempotency protections.

### Source map

| Source | Responsibility to port |
| --- | --- |
| `apps/api/src/jobs/service.ts` | Native client configuration, enqueue/dispatch, native state mapping, reads, controls and business-record enrichment |
| `apps/api/src/jobs/registry.ts` | Validated definitions, real cron expressions/time zones, platform handlers |
| `apps/api/src/jobs/worker.ts` | Schedule reconciliation, native queue subscriptions, handler results/errors and graceful stop |
| `apps/api/src/worker.ts` | Dedicated process, identity, health/readiness, signals and shutdown deadline |
| `apps/api/src/bootstrap.ts`, `platform-app.ts`, `server.ts` | Runtime composition and producer lifecycle |
| `apps/api/src/composition/modules.ts` | Module job registration |
| `packages/module-contracts/src/api.ts` | `PlatformJobDefinition` and module job extension contract |
| `apps/api/src/modules/background/outbox.ts` | Durable event publication through the native queue service |
| Email, privacy, billing, payments and health modules | Replace former dispatch integration while preserving business behavior |

The ten platform definitions cover billing reconciliation, checkout expiry,
transaction checkout maintenance, payment webhook recovery, privacy-export
expiry/generation, email delivery, outbox publication, operational cleanup and
health checks. Read `registry.ts` for exact keys and cron expressions; do not
replace real cron scheduling with approximate elapsed-time polling.

### Execution and failure semantics

- Standard jobs default to five total attempts; operational health uses three.
- Retry delay starts at 15 seconds with exponential backoff/jitter, capped at one
  hour. Native `retryLimit` is total attempts minus one.
- Standard expiration is 900 seconds, with 60-second job heartbeats.
- Worker concurrency defaults to four **per queue, per replica**, not four
  globally. Budget provider capacity and database connections accordingly.
- Platform schedules use UTC and `missed: "once"`: recover the latest missed
  occurrence, not every missed interval.
- Standard terminal evidence is retained for 30 days. Pending work and the
  `platform-dead-letter` queue use 90-day retention policies.
- Native execution is at least once. Keep email delivery IDs as provider
  idempotency keys; skip already-sent deliveries and completed privacy exports.
  Preserve billing/webhook admission and deduplication safeguards.
- Keep privacy upload attempt keys isolated so a losing attempt cannot remove a
  winning export.
- Record operational activity, but explicitly log an activity-write failure
  without retrying an otherwise successful external business operation.
- Retain only safe top-level numeric/boolean handler-result counters. Do not
  copy sensitive payloads into logs or result summaries.

Native states are `created`, `retry`, `active`, `completed`, `cancelled`, `failed`.
The UI labels the first three Queued, Retry scheduled, and Running.

An exhausted original stays `failed`; its native dead-letter copy is normally
`created`. Display the copy as **Dead letter**, including original run/queue and
retry evidence. Redrive uses the native operation; it returns an affected count,
not necessarily a new job ID. Cancellation is allowed for waiting/retry work,
not active execution.

### Database and deployment

Runtime configuration must retain `migrate:false`, `createSchema:false`,
`reindex:false`. Producers must not register as live workers or run schedules.

Port these integration points together:

- `scripts/migrate-job-queue.ts`: run native pg-boss migrations using the
  migration identity; wait for native background migrations and fail explicitly
  on failure/timeout.
- Root `db:migrate`: run application migrations **and** the native queue
  migration step.
- `.github/scripts/provision-postgres-roles.sql`: migration ownership of
  `pgboss`, runtime usage/DML/sequence rights and future default privileges.
  Do not give runtime processes schema-changing credentials.
- `scripts/configure-job-worker.ts` and both Azure deployment workflows:
  reconcile a worker container alongside the API using the same immutable image,
  required environment references/identities, private probes and at least one
  replica. This is a separate process/container, not necessarily an independently
  scaled Container App.
- `scripts/production-deploy-scope.ts`, `verify-container-image.ts`,
  `verify-azure-operations.ts`, `verify-database-restore.ts`,
  `verify-backport-upgrade.ts`, `run-postgres-tests.ts`, root/API package scripts
  and `tsconfig.test-scripts.json`: include the worker and migration tooling.
- `.env.example`/validation: `WORKER_CONCURRENCY` and `WORKER_HEALTH_PORT`;
  remove obsolete Inngest configuration.

Local root `bun run dev` starts API, worker, web and admin. Worker-only startup is
`bun run dev:worker`. Default ports are API 8787, worker health 8788, web 3100 and
admin 3101. Do not start a second worker on the same health port.

Worker `/health` and `/ready` are private endpoints. Readiness checks database
access; shutdown reports unavailable. Graceful handling allows up to 25 seconds
for active work within a 30-second process deadline.

Back up and restore **both `public` and `pgboss`**, then reprovision grants and
verify migrations, readiness, schedules and retained work. An installed npm
package does not mean the native database schema exists. Missing/outdated schema
errors must explain how to run migrations, not silently initialize it at runtime.

### Application migrations and cutover

Source migration numbers are references, **not numbers to reuse blindly**:

| Source migration | Intent |
| --- | --- |
| `0042_pg_boss_cutover.sql` | Requeue published/publishing email or unexpired privacy events only when linked business state proves unfinished |
| `0043_neutral_outbox_dispatch.sql` | Rename the old vendor-specific dispatch column to `dispatch_id`, preserving values |
| `0044_user_date_time_preferences.sql` | Add user display preferences and constraints; described below |

Generate equivalent new migrations in the destination's own lineage. Preserve
its historical migrations and data; do not transplant the source journal or
snapshot chain over a different history.

For an existing deployment: back up, freeze writes as needed, stop old scheduling
and publication, drain/reconcile outstanding provider work, migrate, deploy the
new API/admin/worker together, verify business outcomes, then lift the freeze.
The dispatch-column rename is incompatible with old API SQL. Never run the old
executor and pg-boss consumers concurrently.

Remove active Inngest clients/events/functions/routes, synchronization scripts,
dependencies, environment settings, workflow/deployment hooks, route exemptions
and obsolete tests. Replace intermediate custom execution stores, claims/leases,
scheduler loops, retries and their UI/contracts if they exist in the destination.
Keep the business outbox. Immutable historical migrations or upstream manifests
may still mention old technologies; do not rewrite history just to remove a word.

## 3. Admin Operations redesign

### Information architecture

| Tab/surface | Purpose |
| --- | --- |
| Overview | One health strip, one queue/status matrix, ready/delayed backlog bars, worker diagnostics and a separate dispatch/delivery summary |
| Work items | Individual executions with business context, status/type filters, pagination, inspection and actions |
| Schedules | Recurring cron definitions only, next due time, explicit zone, last execution/result, run-now and history |
| Activity | Operational activity and its own metrics |
| Event outbox | Business-event publication state |
| Email log | Durable email-delivery/provider state |
| Billing drift | Reconciliation differences |

Do not repeat the health strip or queue matrix on every tab. Matrix counts drill
into matching work items. Tabs span the content width and wrap on small screens.
Tab/filter navigation is URL-backed and supports back/forward; clearing filters
must preserve the selected tab and unrelated filters.

Email work items include subject, recipient, delivery reference and source
status; privacy items include export reference/user and source status. Fetch
context in batches, without email bodies, download tokens or storage credentials.
Missing business records must remain inspectable. Execution state and business
state are deliberately separate.

Worker diagnostics show **Live** registrations by default, with **Stopped/All**
filters, newest heartbeat first and ten rows per page. Filter changes reset the
page; refreshed shorter results clamp it. Restarting creates a new registration.
Stopped registrations are history, not queued jobs. Native pg-boss maintenance
cleans inactive registrations after seven days and caps stopped history; no
custom manual archive/delete feature was added.

Show prominent missing-live-worker and dead-letter warnings. Failed API sections
must show unknown/unavailable state, not healthy zero counts. Other sections
should remain usable. Technical payload, correlation and lineage details belong
behind expandable inspection controls.

### Wiring to port

- `apps/api/src/routes/admin-operations.ts` and `openapi.ts`.
- `packages/contracts/src/wire/admin/{requests,responses}.ts` and
  `packages/contracts/src/ts/api/routes.ts`.
- `apps/admin/src/lib/api/{admin,admin.server}.ts`.
- `apps/admin/src/app/[locale]/(backend)/(admin)/admin/operations/page.tsx`.
- `apps/admin/src/components/layout/backend/admin/operations/`
  `job-operations.tsx` and `operations-monitor.tsx`.

Reads under `/admin/operations`: `/jobs`, `/job-queue-stats`, `/job-runs`,
`/job-runs/:runId`. Run listing supports `jobKey`, `status`, `limit`, `offset`.
Mutations are `POST /jobs/:jobKey/run` with `{secret,payload}` and
`POST /job-runs/:runId/redrive` or `/cancel` with `{secret}`.

Preserve admin authorization, rate/request limits, `ADMIN_SECRET` confirmation,
audit events and impersonation restrictions. Do not expose these as ordinary
customer endpoints.

## 4. Shared themes and Appearance settings

### Implemented behavior

Both apps have **Settings > Appearance**, including a direct localized
`/settings/appearance` route. Display mode (`light`, `dark`, `system`) and color
family are independent choices.

There are 18 families, each with light/dark variants: Monokai, GitHub, Anthropic,
Tokyo, Classic, Solarized, Ocean, Forest, Catppuccin, Rose Pine, Lavender, Peach,
Sandstone, Nord, Dracula, Gruvbox, One and Midnight. Anthropic is the default.
Variant names include Tokyo Day/Night, Catppuccin Latte/Mocha and Rose Pine Dawn.

The gallery uses larger application previews, localized descriptions, accessible
radio controls and a selection indicator. Previews use the **same palette
function** as the application, not separately maintained swatches.

Appearance is **browser-local, not account-persisted**:

- The default storage keys are `theme` and `theme-palette`.
- Existing valid light/dark/system preferences remain usable.
- Changes apply immediately and synchronize between tabs on the same origin.
- Customer and admin on different origins have independent preferences.
- A shared device/browser does not currently isolate appearance by signed-in
  account or tenant. Account/tenant branding would be an additional feature.

### Source map and integration requirements

| Source | Responsibility |
| --- | --- |
| `packages/frontend-shared/src/themes.ts` | Typed family/mode constants, validators, names, all light/dark palettes and `getThemeVariables` |
| `packages/frontend-shared/src/theme.tsx` | Shared provider/hook, storage subscriptions, system-mode subscription, application to document root |
| `packages/frontend-shared/src/settings/appearance-card.tsx` | Shared settings-card factory, previews and controls |
| `packages/frontend-shared/src/settings/{index,deps}.ts` | Settings factory integration and UI dependencies |
| `apps/{web,admin}/src/components/providers/theme-provider.tsx` | Compatibility re-export of shared provider/hook |
| Both settings card adapters and settings pages | Render Appearance alongside existing account settings |
| Both `settings/appearance/page.tsx` routes | Re-export settings page so direct navigation/reload works |
| Both `src/messages/{en,fr,nl}.json` | Appearance labels, descriptions and errors |
| Both `src/app/globals.css` | Include shared package classes in Tailwind generation |
| Both `src/components/ui/sidebar.tsx` | Use complete color variables directly in outline shadows |

The provider uses `useSyncExternalStore` for hydration-safe preference/media-query
subscriptions, sets the root light/dark class, `color-scheme`, `data-theme`, and
semantic CSS variables. Keep existing hydration guards in theme controls.
Do not reintroduce duplicated providers or `next-themes`.

Palettes cover backgrounds, surfaces, foregrounds, primary/accent, inputs,
borders/rings, destructive colors, sidebar/navigation and five chart colors.
Use semantic tokens throughout, not hard-coded palette-specific page styles.
These variables contain complete colors: use `var(--sidebar-border)`, **not**
`hsl(var(--sidebar-border))`.

Both apps need:

```css
@source "../../../../packages/frontend-shared/src";
```

Also export the shared `./theme` and `./themes` package subpaths. Missing either
Tailwind scanning or package exports can leave the source looking correct while
the actual gallery/provider fails in another workspace.

## 5. Account date and time preferences

Unlike themes, these are **stored per account in PostgreSQL**.

- `dateFormat`: `dd/MM/yyyy`, `MM/dd/yyyy`, or `yyyy-MM-dd`.
- `timeFormat`: `24h` or `12h`.
- Defaults: day-first and 24-hour.
- Settings location: **Settings > Profile > Date and time**, with its own save
  action and live preview; address/profile completion is not required to save.
- Apply to both apps: lists, details, Operations, billing, chart axes/tooltips,
  notifications history, sessions/passkeys, and date-picker summaries.

### End-to-end wiring

| Source | Change |
| --- | --- |
| `packages/auth-shared/src/date-time.ts` | Canonical values, types and defaults |
| `packages/auth-shared/src/additional-fields.ts` | Writable Better Auth fields with explicit Zod input validation |
| `packages/platform-db/src/schema/auth.ts` | Non-null user columns, defaults and database check constraints |
| Migration `0044_user_date_time_preferences.sql` | Additive upgrade for existing accounts |
| `packages/contracts/src/wire/auth/responses.ts` | Validated session DTO preferences |
| API `/me/session` and admin `/session` | Read preferences using authenticated account identity |
| `packages/frontend-shared/src/date-time-format.ts` | Pure formatter and calendar-date/period handling |
| `packages/frontend-shared/src/date-time.tsx` | Memoized formatter context, `DateTime` component and `useDateTime` |
| Shared `settings/date-time-card.tsx`, settings dependencies/factory | Independent preference controls and save flow |
| Both app `components/providers/date-time-provider.tsx` | Bridge server and client auth preferences |
| Both protected layouts | Wrap account content in the provider |
| Both message catalogs and date-displaying components | Localized settings and consistent output |
| `apps/api/src/modules/privacy/service.ts` | Include preferences in exported profile data |

Important porting details:

1. Better Auth enum field declarations alone are not runtime input validation.
   Keep explicit validators so invalid submissions return 400 rather than a
   database-constraint 500.
2. Narrowed session middleware may drop additional fields. Explicitly propagate
   preferences into both server session DTOs; account deletion remains an error.
3. Reuse the existing hydration-pending mechanism for control disabled state.
   A server/client mismatch can leave native selects disabled after hydration.
4. Display instants in the device's time zone, with deterministic UTC server
   snapshots for hydration. Time zone is not another saved account setting here.
5. Date-only `YYYY-MM-DD` values are calendar days: never shift them west/east of
   UTC. Preserve stored ISO timestamps, API/JSON/export values, native input
   values, cron time zones, and relative labels.
6. Use `DateTime`/`useDateTime` from `@platform/frontend-shared/date-time`.
   Non-React code can use `createDateTimeFormatter` with explicit preferences and
   zone. Remove old app-local formatting helpers after migrating all consumers.
7. Port package exports and dependency declarations too, including auth-shared
   validation and its use from contracts. Do not bypass types with casts.

## 6. Additional decisions required for a multitenant destination

These are **adaptation requirements**, not claims that this single-tenant source
already implements tenant isolation.

- **Job scope:** distinguish global platform work from tenant work. Carry and
  validate trusted tenant identity through outbox rows, job envelopes, handlers,
  correlation and audit records. Never trust an arbitrary payload tenant ID as
  authorization.
- **Data access:** scope every business-record lookup and mutation, including
  email/export enrichment, to the job's tenant. Reestablish database/RLS context
  for each attempt; workers have no HTTP request context.
- **Admin access:** distinguish platform operators from tenant administrators.
  Tenant-scoped lists, counts, payload inspection, manual run, cancellation,
  redrive and dead-letter lineage must not leak other tenants' work.
- **Database permissions:** native queue privileges do not create tenant
  isolation. Review direct queue-schema access and any raw SQL separately.
- **Schedules:** decide whether recurring work is global, fans out into
  tenant-specific jobs, or has per-tenant schedules. Do not accidentally run a
  global billing scan once per tenant.
- **Ownership:** the source worker reconciles schedules against its registry.
  Do not share that schedule namespace with unrelated applications or
  independently managed registries without changing ownership/reconciliation.
- **Fairness:** local queue concurrency is not per-tenant throttling. Decide
  quotas/fairness and provider limits so one tenant cannot monopolize workers.
- **Idempotency:** keys and business constraints must include tenant scope when
  record/event identifiers are not globally unique.
- **Preferences/branding:** account date/time is user-level in this source;
  themes are browser-level. Define precedence explicitly if adding tenant
  branding or tenant defaults, and handle tenant/account switching.
- **Tests:** use two tenants with adversarial record references and verify
  isolation across reads, actions, exports, retries, counts and notifications.

## 7. Recommended implementation sequence and acceptance checks

1. Inventory destination dispatchers, schema/migration lineage, deployment,
   tenant boundaries, UI providers and existing product handlers.
2. Port queue contracts, native service/registry, producer integration and worker.
   Add destination-specific tenant scoping before exposing queue APIs.
3. Add role provisioning, application/native migrations, worker deployment,
   readiness and full-database backup/restore verification.
4. Port Operations APIs/contracts and UI together; preserve authorization and
   distinguish unavailable state from empty results.
5. Port themes/provider/gallery, CSS scanning, routes and translations.
6. Port account preferences through schema, auth validators, sessions, providers,
   settings, exports and every displayed date consumer.
7. Remove obsolete active Inngest/custom-executor code and settings. Preserve
   legitimate business outbox logic and immutable migration history.
8. Exercise the destination's existing checks and add equivalent regression
   coverage. Report actual destination results, not source results.

Useful source tests to adapt:

- `apps/api/tests/modules/jobs/registry.test.ts`.
- `apps/api/tests/integration/jobs.integration.test.ts`,
  `jobs-migration.integration.test.ts`, `background-reliability.integration.test.ts`.
- `apps/admin/tests/components/{job-operations,operations-monitor}.test.ts`.
- `apps/admin/tests/e2e/job-operations.system.spec.ts`.
- `packages/frontend-shared/tests/themes.test.ts`.
- `apps/web/tests/components/appearance.test.ts` and
  `apps/web/tests/app/settings-appearance.test.ts`.
- `packages/frontend-shared/tests/date-time.test.tsx`.
- `apps/api/tests/contracts/date-time-preferences.test.ts` and
  `tests/integration/date-time-preferences.integration.test.ts`.
- `apps/admin/tests/e2e/date-time-preferences.system.spec.ts`.

Typical commands, adjusted to destination scripts:

```sh
bun run typecheck:all
bun run lint:strict
bun run test:all
bun run db:check
bun run check:architecture
bun run check:secrets
# Set TEST_DATABASE_URL to a disposable test database, never a live database:
bun run test:integration:postgres
bun run test:e2e:admin:system
```

Verify actual delivery/export completion, retries, worker restart/recovery,
dead-letter inspection/redrive, authorization, readiness and migrations under
least-privileged runtime credentials. Verify worker history filtering/paging.
Verify all themes in both modes, persistence/reload, same-origin tab updates,
system-mode changes, localized Appearance deep links and chart/sidebar colors.
Verify all six date/clock combinations, rejected invalid inputs, independent
accounts, reload persistence, DST and a browser time zone west of UTC.

For production cutover, keep API and worker on the same reviewed release and
retain queue evidence. Do not roll back only one runtime or restart the old
executor against the new schema.

## Follow-up: canonical login aliases and support codes

When porting the production login fixes, copy `canonicalBrowserUrl` from
`packages/frontend-shared/src/proxy.ts` and invoke it before authentication in
both frontend proxies. Production Azure-generated browser URLs redirect to each
app's configured HTTPS `NEXT_PUBLIC_APP_URL`, preserving path/query. Do not point
the admin alias at the customer origin. The API additionally redirects only its
browser `/login` and localized login routes to `APP_URL`; it remains a JSON API.
Preserve API health/static matcher exclusions. Keep explicit trusted origins,
CORS and cookie domains consistent; do not introduce a wildcard allowlist or
rely on CORS to override browser cross-site cookie restrictions.

Standalone Next.js may construct `request.url` with an internal container
hostname. Pass the incoming `Host` header to the canonical-origin helper, and
test this against a finished production container, not only synthetic requests.
CI's frontend container checks exercise the Azure alias and canonical login
using separate Host headers. Azure revision waits must accept both `Running`
and healthy `RunningAtMaxScale`, while still requiring the intended revision to
be the latest ready revision.

Copy the contracts error catalog/aliases/status mapper, shared `errors` and
`toast` package exports, API transport formatting, and sanitized client-log code
metadata. Both apps use the shared toast wrapper, coded form/destructive-alert
primitives and coded auth/crash boundaries. Custom inline errors need
`formatErrorMessage` or `errorContent`; new machine codes need catalog guidance.
API request logging normalizes error categories, preserves existing diagnostic
headers and exposes `X-Request-Id` / `X-Error-Code` through CORS. Client log
contracts and ingestion retain `errorCode` without weakening redaction.

Port the protected admin `/admin/error-codes` page, navigation and en/nl/fr
labels, plus Logs' error-code column and loaded-entry filtering. Technical
catalog explanations are English. Stable `[CODE]` values identify categories;
`[API-request-id]` identifies an incident. Next.js digests identify render
failures. Generic `OPERATION_FAILED` is deliberately not an exact diagnosis.
Browser/network failures can have no API logs. Log filtering covers only the
latest 200 entries in the selected file, not all historical logs.

Regression coverage includes shared error/toast/transport tests, both app proxy
tests, API login aliases and request-code middleware, plus localized searchable
admin catalog tests. Re-run destination authentication and authorization tests;
in a multitenant derivative, keep error/log access and canonical-domain mapping
tenant-aware without exposing one tenant's logs to another.
