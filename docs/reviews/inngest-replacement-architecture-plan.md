# Inngest Replacement Architecture Plan

## Purpose

This document describes how to replace Inngest with a custom, self-hosted background job system that provides:
- scheduled job execution
- event-driven async execution
- retries and dead-letter handling
- durable job state in PostgreSQL
- a first-class admin operations overview comparable to the most useful parts of Inngest

This plan is intended as a handoff to another coding agent for implementation.

---

## 1. Context and current state

The current repository uses Inngest for:
- cron-like recurring jobs
- event-driven background task execution
- deploy-time function synchronization
- some manual/admin-triggered job submission flows

Important current pieces already exist and should be reused:
- `background_events` durable outbox table
- `email_deliveries` table
- `operational_events` table
- admin operations UI for outbox events, emails, activity, billing drift
- service-layer implementations for the actual work

Current architecture is roughly:

```text
API request / domain action
  -> write durable outbox row in Postgres
  -> publish to Inngest
  -> Inngest executes handler
  -> app persists status / side effects
```

This means the repository already has the durable state model needed for an internal replacement.

---

## 2. Recommended target architecture

### Replace Inngest with:
1. a dedicated worker process
2. a Postgres-backed scheduler and job-run store
3. a job registry in application code
4. an expanded admin operations control plane

### Target architecture

```text
API request / domain action
  -> write durable outbox row or enqueue a job run in Postgres
  -> internal worker claims pending work
  -> worker executes service handler
  -> worker records attempts, result, error, next retry, and audit/operational events
```

### Design goals
- no third-party workflow SaaS dependency
- no loss of durability
- no duplicate execution under multiple replicas
- visibility into queued/running/failed/succeeded jobs
- manual redrive and manual run-now from admin UI
- safe retries with backoff
- simple enough for a single-tenant boilerplate

---

## 3. Core architectural decisions

## 3.1 Separate concepts: outbox events vs job runs

Keep these distinct:

### A. Outbox / domain events
Use for business-originated async events such as:
- email delivery requested
- privacy export requested
- billing reconciliation requested

Existing table:
- `background_events`

### B. Executable job runs
Add a new execution tracking layer for:
- cron jobs
- event-triggered work once materialized for execution
- manual admin-triggered runs
- retries and dead letters

New tables to add:
- `job_definitions` (optional, if runtime metadata should also persist)
- `job_runs` (required)
- optionally `job_run_logs` or `job_run_steps` later, but not required in v1

Recommendation:
- make `job_runs` required in v1
- keep `job_definitions` code-defined unless persistence is clearly needed

---

## 3.2 Dedicated worker process

Create a dedicated worker entrypoint, for example:
- `apps/api/src/worker.ts`

This worker should:
- poll due scheduled jobs
- poll pending outbox events that require execution
- claim work using DB leases or advisory locks
- execute job handlers
- persist run status, attempts, timing, results, and errors
- emit operational/audit events

It should be deployable as a separate runtime process/container from the main API.

---

## 3.3 Code-defined job registry

Replace Inngest function registration with an internal registry.

Suggested shape:

```ts
type JobTrigger =
  | { type: "cron"; everyMs: number }
  | { type: "manual" }
  | { type: "event"; eventName: string };

type JobDefinition = {
  key: string;
  name: string;
  description: string;
  trigger: JobTrigger;
  maxAttempts: number;
  leaseMs?: number;
  handler: (payload: unknown) => Promise<unknown>;
};
```

Examples of jobs to model from current Inngest usage:
- platform billing reconciliation
- expire checkout intents
- transaction checkout maintenance
- payment webhook recovery
- expire privacy exports
- generate privacy export
- deliver email
- publish pending events
- cleanup operational records
- operational health check

---

## 4. Database changes

## 4.1 Keep existing `background_events`

Existing fields already useful:
- status
- attempts
- nextAttemptAt
- lockedAt
- lockedBy
- lastError
- createdAt / updatedAt

Change recommendation:
- rename `inngestEventId` to something vendor-neutral eventually, e.g. `externalDispatchId` or `jobRunId`
- for backward-compatible migration, do not rename immediately
- in v1, it is acceptable to leave the name in place and stop using it for Inngest semantics

---

## 4.2 Add `job_runs`

Add a new table, suggested fields:

```text
id UUID PK
job_key TEXT NOT NULL
trigger_type TEXT NOT NULL            -- cron | event | manual
status TEXT NOT NULL                  -- queued | running | succeeded | failed | retry_scheduled | dead_lettered | cancelled
attempt INTEGER NOT NULL DEFAULT 0
max_attempts INTEGER NOT NULL
scheduled_for TIMESTAMPTZ NOT NULL
started_at TIMESTAMPTZ NULL
finished_at TIMESTAMPTZ NULL
locked_at TIMESTAMPTZ NULL
locked_by TEXT NULL
lease_expires_at TIMESTAMPTZ NULL
last_error TEXT NULL
payload JSONB NOT NULL DEFAULT '{}'
result_summary JSONB NULL
correlation_id TEXT NULL
source_event_id UUID NULL             -- FK to background_events.id when job originates from outbox event
created_by_user_id TEXT NULL          -- for manual jobs
created_at TIMESTAMPTZ NOT NULL
updated_at TIMESTAMPTZ NOT NULL
```

Indexes to add:
- `(status, scheduled_for)`
- `(job_key, created_at desc)`
- `(source_event_id)`
- `(correlation_id)`
- `(locked_by, lease_expires_at)`

Constraints:
- status check constraint
- nonnegative attempt counts
- lease consistency checks

---

## 4.3 Optional `job_schedules` persistence

Not required in v1.

If needed later, add a persistence model for:
- paused schedules
- overridden frequencies
- admin-disabled jobs
- last scheduled time

For v1, schedules can stay code-defined.

---

## 5. Worker execution model

## 5.1 Claiming work

Use one of:
- Postgres advisory locks, or
- row-based leases with `locked_at`, `locked_by`, `lease_expires_at`

Recommendation for this repo:
- use row-based leases, because the repo already uses a similar model in `background_events`
- this makes state visible in the DB and easy to inspect in admin UI

Claim flow:
1. find due rows with status `queued` or `retry_scheduled`
2. atomically update to `running` if lease is free/expired
3. set `locked_by`, `locked_at`, `lease_expires_at`
4. execute handler
5. set terminal or retry status

---

## 5.2 Retry policy

Recommended statuses:
- `queued`
- `running`
- `succeeded`
- `failed`
- `retry_scheduled`
- `dead_lettered`
- `cancelled`

Recommended retry behavior:
- exponential backoff
- configurable `maxAttempts`
- when `attempt >= maxAttempts`, move to `dead_lettered`

Store:
- last error message
- next scheduled retry
- attempt count

---

## 5.3 Scheduler loop

The worker should periodically evaluate code-defined scheduled jobs and enqueue runs only when due.

Implementation pattern:
- for each cron-like job, derive a deterministic dedupe window key
- insert a `job_runs` row only if not already enqueued for that window

Example dedupe key ideas:
- `platform-billing-reconciliation:2026-10-19T07`
- `platform-cleanup-operational-records:2026-10-19`

This prevents duplicate schedule enqueue across multiple worker replicas.

---

## 5.4 Outbox-to-job bridge

For event-driven work, the outbox publisher should stop calling `inngest.send(...)`.

Instead:
- it should create `job_runs` from pending `background_events`
- or directly interpret the outbox event as the executable record if the job model is unified

Recommendation:
- keep `background_events` as the durable domain event store
- enqueue a `job_runs` record referencing `source_event_id`
- this produces a clearer execution history

---

## 6. Admin overview requirements

The goal is to preserve the operational visibility value Inngest provided.

## 6.1 Keep and expand existing operations UI

Current useful UI already exists in:
- `apps/admin/src/components/layout/backend/admin/operations/operations-monitor.tsx`

Keep these views:
- outbox events
- email deliveries
- operational activity
- billing drift/reconciliation

Add these views:

### A. Scheduled Jobs
Show:
- job key / name
- description
- schedule
- next due time
- last run time
- last result
- failure streak
- whether enabled/disabled (if implemented)

Actions:
- run now
- pause/resume (optional in v1)
- inspect history

### B. Active Runs
Show:
- running jobs
- worker id
- started at
- attempt number
- age / duration
- source event id / correlation id

Actions:
- cancel (optional)
- inspect payload

### C. Run History
Show:
- most recent runs
- status
- duration
- attempt count
- trigger type
- payload summary
- last error

Actions:
- redrive
- rerun now

### D. Dead-letter / retry queue
Show:
- dead-lettered runs
- retry-scheduled runs
- oldest pending age

Actions:
- redrive
- cancel
- bulk requeue (optional)

---

## 6.2 API endpoints to add

Suggested admin endpoints:
- `GET /admin/operations/jobs`
- `GET /admin/operations/job-runs`
- `GET /admin/operations/job-runs/:runId`
- `POST /admin/operations/jobs/:jobKey/run`
- `POST /admin/operations/job-runs/:runId/redrive`
- `POST /admin/operations/job-runs/:runId/cancel` (optional)
- `POST /admin/operations/jobs/:jobKey/pause` (optional)
- `POST /admin/operations/jobs/:jobKey/resume` (optional)

Use existing admin secret / admin auth patterns where appropriate.

---

## 7. Migration plan

## Phase 1 — Observability foundation
Implement first:
- `job_runs` table
- worker process skeleton
- job registry abstraction
- admin API for job runs
- admin UI tabs for scheduled jobs and job runs

Do not remove Inngest yet.

Success criteria:
- the system can display internal job run history even if execution is still partly Inngest-driven

---

## Phase 2 — Move low-risk scheduled jobs
Migrate easier cron jobs first:
- expire checkout intents
- expire privacy exports
- cleanup operational records
- publish pending events

Success criteria:
- these jobs run only through the internal worker
- status/history visible in admin UI

---

## Phase 3 — Move event-driven jobs
Migrate:
- deliver email
- generate privacy export
- webhook recovery

Success criteria:
- outbox events create internal runs instead of Inngest events
- admin can inspect runs and redrive failures

---

## Phase 4 — Move high-value jobs
Migrate:
- billing reconciliation
- manual reconcile triggers
- any product/module-contributed Inngest functions

Success criteria:
- no critical platform job depends on Inngest anymore

---

## Phase 5 — Remove Inngest integration
Remove:
- `apps/api/src/inngest/*`
- `/api/inngest` route
- deploy-time sync step
- Inngest env vars and docs
- module contract support for `inngestFunctions`

Also clean up:
- tests
- workflow docs
- production recovery docs

---

## 8. Files likely to change

## Runtime / background system
- `apps/api/src/bootstrap.ts`
- `apps/api/src/platform-app.ts`
- `apps/api/src/modules/background/outbox.ts`
- `apps/api/src/routes/payments.ts`
- `apps/api/src/routes/admin.ts`
- `apps/api/src/routes/admin-operations.ts`
- new worker entrypoint, e.g. `apps/api/src/worker.ts`
- new internal jobs modules, e.g. `apps/api/src/jobs/*`

## Schema / DB
- `packages/platform-db/src/schema/jobs.ts`
- new migration files under `packages/platform-db/drizzle/*`

## Admin UI
- `apps/admin/src/components/layout/backend/admin/operations/operations-monitor.tsx`
- admin operations page components/services/schemas

## Contracts
- `packages/contracts/*` for new admin job run APIs
- `packages/module-contracts/src/api.ts`
- `apps/api/src/composition/modules.ts`

## Remove later
- `apps/api/src/inngest/client.ts`
- `apps/api/src/inngest/events.ts`
- `apps/api/src/inngest/functions.ts`
- `apps/api/src/routes/inngest.ts`
- `scripts/sync-inngest.ts`
- workflow references to Inngest sync

---

## 9. Testing requirements

Add/keep tests for:
- enqueueing scheduled jobs exactly once per schedule window
- lease/claim behavior under concurrency
- retries and exponential backoff
- dead-letter transition after max attempts
- manual redrive
- admin listing APIs
- worker recovery of stale locks
- email/privacy/reconciliation job execution
- no duplicate side effects on retries

System/integration tests should cover:
- scheduled job visible in admin UI
- failed run visible in admin UI
- manual redrive updates state correctly

---

## 10. Non-goals for v1

Avoid overbuilding on first implementation.

Not required in v1:
- DAG/workflow graph orchestration
- step-by-step visual timelines
- distributed tracing integration
- pausing individual in-flight runs
- multi-tenant job partitioning
- custom cron expression editor in admin UI

The v1 goal is practical operational equivalence, not a full Inngest clone.

---

## 11. Acceptance criteria

The Inngest replacement is successful when all of the following are true:

1. No production runtime path depends on Inngest
2. Cron-like jobs run via the internal worker
3. Event-driven async work runs via the internal worker
4. Retries, backoff, and dead-letter states are persisted in Postgres
5. Admin UI shows:
   - scheduled jobs
   - current runs
   - recent run history
   - failed/dead-lettered runs
   - outbox events
   - email deliveries
6. Admin can manually trigger and redrive jobs
7. Deploy workflows no longer need Inngest synchronization
8. Production observability is sufficient for operators to understand:
   - what is queued
   - what is running
   - what failed
   - what retried
   - what needs manual intervention

---

## 12. Recommended implementation order for another agent

1. Add `job_runs` schema and migrations
2. Add worker runtime and lease-based claiming
3. Add job registry abstraction
4. Add admin read APIs for job definitions and job runs
5. Add admin UI tabs for scheduled jobs / run history
6. Migrate low-risk scheduled jobs
7. Migrate event-driven jobs
8. Migrate billing reconciliation
9. Remove Inngest runtime/deploy integration
10. Update docs and tests

---

## 13. Final recommendation

The best replacement for this repo is **not** another SaaS workflow engine.

The best fit is:
- **Postgres-backed job state**
- **dedicated internal worker**
- **code-defined schedules and job registry**
- **expanded admin operations dashboard**

That gives most of the operational value of Inngest while keeping cost and platform complexity under your control.
