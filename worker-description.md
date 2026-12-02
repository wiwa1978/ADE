# Workers, queues and pg-boss: the simple explanation

## Imagine a restaurant

You order a pizza. The waiter writes your order on a ticket and puts it in the
kitchen. A cook picks up the ticket and makes your pizza.

The waiter does not stand beside the oven until the pizza is ready. The waiter can
help the next customer while the cook works.

Our application works in a similar way:

| Restaurant | Application | What it does |
| --- | --- | --- |
| Waiter | API | Accepts a request and records the work that needs doing. |
| Order ticket | Job, or work item | Describes one piece of work, such as sending one email. |
| Ticket tray | Queue | Holds tickets until they can be worked on. |
| Cook | Worker | A separate running program that performs the work. |
| Kitchen manager | pg-boss | Organizes tickets, schedules, safe claiming, retries and results. |
| Order book | PostgreSQL | Saves the tickets and their progress so they survive restarts. |
| Alarm clock | Schedule | Says when a new ticket should be created automatically. |

**A queue is a place to keep work. A worker is the program that does the work.**
Neither the queue nor the admin screen is a worker.

## Why not make the API do everything immediately?

Some work takes time. Sending an email might require waiting for another service.
Preparing a privacy export might require gathering data and uploading a file.

We do not want a customer to stare at a spinning page while all that happens.
Instead, the API saves the request, and a worker finishes the slow part.

This also makes failures easier to handle. If the email provider is temporarily
unavailable, the ticket can wait and be tried again.

Saving the work does **not** mean it has already finished. It means the application
has remembered that it needs doing.

## What exactly is pg-boss?

pg-boss is a library used by our application. It is not a website we must keep open,
and it is not another service we must subscribe to.

It stores its job information in PostgreSQL, in tables under the `pgboss` schema.
Our worker uses it to:

- Find work that is ready.
- Safely claim a ticket so two workers do not normally pick it up together.
- Record whether the work is running, finished or failed.
- Wait before retrying failed work.
- Keep exhausted failures in a dead-letter queue for an operator to inspect.
- Create work from recurring schedules.

**pg-boss manages execution; our application services perform the actual business
work.** For email, the worker calls our email service, which calls the configured
email provider. pg-boss itself is not an email provider.

There is no second, custom job execution engine alongside pg-boss.

## One worker does not mean one job or one queue

One cook can take tickets from several trays. Similarly, one worker program can
serve several queues and work on multiple tickets at a time.

The platform currently defines ten work types:

| Work type | Plain-language meaning |
| --- | --- |
| Billing reconciliation | Check whether our billing records agree with the payment provider. |
| Expire abandoned checkouts | Close old checkout attempts that were never finished. |
| Checkout maintenance | Release stale basket claims and expire pending orders. |
| Payment webhook recovery | Retry processing payment notifications that previously failed. |
| Expire privacy exports | Remove export files that are no longer meant to be available. |
| Privacy export | Prepare one person's requested data export. |
| Email delivery | Send one saved email delivery request. |
| Dispatch outbox events | Turn remembered business events into queued work. |
| Clean up operational records | Remove old records according to retention rules. |
| Operational health check | Look for operational backlogs that need attention. |

So **ten queues do not require ten worker programs**. One running worker can serve
all ten. Product modules can add more work types.

In development, start with one worker process. Production can use multiple worker
replicas sharing the same database; pg-boss coordinates their claims.

## Three ways a ticket can appear

### 1. Something happened

A person requests a privacy export, or the application needs to send an email.
That event leads to a work item.

### 2. The alarm clock rang

A schedule says, for example, "check billing every hour." When the time arrives,
pg-boss creates a work item for a worker to execute.

The schedule is the repeating rule. A work item is one actual occurrence.

### 3. An administrator clicked Run now

The admin screen adds a manual work item. It still goes through the queue and
worker; the browser does not execute it itself.

Some work types need a payload: extra information on the ticket. Email delivery
needs an existing delivery ID. A privacy export needs the existing export request
and user IDs. Run now is not a form for composing a new email.

## Follow one email through the system

```text
The application needs to send an email
  |
  v
Save an email delivery record and an outbox event
  |
  v
The outbox publisher creates a pg-boss work item
  |
  v
A worker picks up the work item
  |
  v
Our email service asks the email provider to send it
  |
  v
Save the delivery outcome and the job's execution result
```

The **outbox** is like a notebook saying, "we must remember to tell the kitchen."
It is saved as part of the business transaction. The queue is where the kitchen's
executable tickets live.

These records answer different questions:

| Record | Question it answers |
| --- | --- |
| Outbox event | Did we remember the business request, and dispatch it to the queue? |
| pg-boss work item | Is a worker waiting, running, retrying or finished with this execution? |
| Email delivery record | What happened to the actual email delivery? |

**An outbox event marked `published` does not mean the email was sent.** It means
the work was dispatched.

Seeing an email in more than one of these views does not automatically mean it was
sent more than once. You are looking at different stages of the same story.

## What do the states mean?

| Screen label | Meaning |
| --- | --- |
| Queued | The ticket is saved, but a worker has not started this attempt yet. |
| Running | A worker is currently handling the ticket. |
| Retry scheduled | An attempt failed; pg-boss has arranged another try. |
| Completed | This execution finished successfully. |
| Failed | This execution exhausted its retries. Its original failure stays in history. |
| Cancelled | Waiting work was stopped before another attempt began. |
| Dead letter | A failed ticket has been placed aside for an operator to investigate. |

A dead letter is a special copy of failed work, not an extra successful execution.
Internally, that copy normally has the pg-boss state `created`; the screen labels
it **Dead letter** to explain its purpose.

Two more useful labels:

- **Ready now:** waiting work that is allowed to start immediately.
- **Delayed:** waiting work whose due time is still in the future.

A delayed ticket is not necessarily stuck. It may simply be waiting for its retry
time.

### What if a worker stops?

Saved work stays in PostgreSQL. Another worker can pick up available work, and
pg-boss can recover interrupted attempts after their timeout or missed heartbeat.

If **all workers are stopped**, jobs do not execute and schedules do not produce
new work until a scheduler-enabled worker returns. This setup recovers the latest
missed scheduled occurrence rather than replaying every missed interval.

Recovery can sometimes cause work to be tried more than once. Our handlers must
therefore make retries safe. For example, email delivery checks whether the email
was already sent and uses the delivery ID as the provider's idempotency key.
This is not a promise that every possible external action happens exactly once.

## How to start it without getting confused

Run these commands from the **repository root**, not from `apps/api`.

### Option A: start the whole application

```sh
bun run dev
```

This starts:

| Program | Local port | Purpose |
| --- | --- | --- |
| API | 8787 | Handle requests from the applications. |
| Worker health server | 8788 | Report whether the separate worker is ready. |
| Customer web application | 3100 | The customer-facing pages. |
| Admin application | 3101 | The administrator-facing pages. |

**Do not also start a second worker manually when this command already runs one.**

### Option B: the API and frontends are already running

In a separate terminal:

```sh
bun run dev:worker
```

Keep that terminal running while you want background work to progress.

Starting only the API with `bun run dev:api`, or running `bun run dev` from inside
`apps/api`, does **not** start the worker.

### Before the first start

The database needs both application tables and pg-boss tables. From the repository
root, run the migrations with the correct migration-role connection string:

```sh
MIGRATION_DATABASE_URL='<migration-role URL for the same database>' bun run db:migrate
```

This applies all pending migrations, not just pg-boss changes. Use the migration
identity for this step; production runtime credentials must not change schemas.
The API and worker must use the same database. Installing packages with
`bun install` alone does not create the database tables.

### Common messages

| Message | Meaning and next step |
| --- | --- |
| No live pg-boss workers are reporting | The admin API cannot see a current worker heartbeat in its database. Start the worker, check its terminal for startup errors, and confirm it uses the same database as the API. An open admin page is not enough. |
| `EADDRINUSE` on port 8788 | Something already owns the worker health port, often another worker you started. Check the other terminal; do not start another copy on the same port. |
| pg-boss is not installed / database requires migrations | The package may be installed, but the connected database still needs its queue migrations. |
| A particular job keeps retrying | A live worker can still encounter a failing job. Inspect that item's error and check its email, storage or payment-provider configuration. |

The worker's local readiness endpoint is:

```sh
curl http://localhost:8788/ready
```

Also check **Operations > Overview > Live workers**. A heartbeat is a regular
"I am still here" message, not a separate job you need to start.

## A tour of the Operations screen

The screen is a **window into the kitchen**, not the kitchen itself. Closing the
browser does not stop a worker. Keeping the browser open does not start one.

### Overview: is the kitchen healthy?

This is the starting point.

- The small health strip shows waiting work, running work, dead letters and live
  workers.
- The queue matrix has one row per work type. Click its name to see its history,
  or a nonzero state count to see matching work items.
- Backlog bars show ready work in blue and delayed work in amber. Empty queues
  stay quiet instead of displaying lots of zero-state buttons.
- **Dead letters** are tickets still awaiting intervention. **Failed history**
  includes old failures, even after an operator has redriven the work.
- Expand **Worker diagnostics** to inspect worker identities, assigned queues and
  heartbeats, newest heartbeat first. It shows **Live** workers by default; select
  **Stopped** or **All** to inspect past registrations. Results are paginated,
  ten workers per page.
- **Dispatch and delivery** summarizes business records separately from execution.

The overview counts cover the full retained backlog/history, not just the current
page of work items. On a narrow screen, scroll the matrix horizontally to compare
its columns.

Stopped worker registrations are diagnostic history, not waiting jobs. Restarting
a worker creates a new registration; the old one does not become live again.
There is no need to keep the entire history on screen, or manually archive it.
pg-boss automatically removes registrations with no heartbeat for seven days and
also limits stopped history during registration and maintenance. These cleanups
do not delete queued jobs or business records.

### Work items: what is happening to this particular ticket?

Each row is one execution. Select a work type and state to narrow the list.

Email items show their subject, recipient and delivery reference. Privacy exports
show their request reference and user. Rows also show execution state, timing,
attempts and errors.

**Source status** is the state of the associated business record. It is not the
same as the execution state. For example, a rerun may be queued even though the
original email delivery record already says `sent`; the handler should recognize
that and avoid sending it again.

Use **Inspect** for readable details. Expand **Technical details and payload** when
you need full IDs, payloads, correlation or dead-letter lineage.

### Schedules: which alarm clocks are set?

This tab lists recurring jobs: their cron expression, time zone, next due time and
last execution. Due-time dates are displayed in your local time.

Email delivery and privacy export generation are event-driven, so they do not
appear here as recurring schedules. Find them under Overview or Work items.
Some work types, such as billing reconciliation, support both scheduled and
event-driven execution.

### Activity: what happened around the application?

This is the activity log: logins, recorded product operations and job outcomes.
Its activity counters and search filters belong here, rather than on every tab.

### Event outbox: did the request reach the kitchen?

This shows durable business events and their publication state. It helps you find
requests that have not yet become executable work.

An event can be published while its work item is still waiting or running.

### Email log: what happened to the actual email?

This shows delivery records, recipients, subjects, provider attempts and errors.
For the worker's execution state, use Work items instead.

### Billing drift: do the money records agree?

This shows differences found between our records and the payment provider,
reconciliation results, and issues an administrator may need to handle.

A reconciliation job being completed does not necessarily mean there are no
business discrepancies; inspect the reconciliation outcome too.

### Buttons that change work

| Action | What it means |
| --- | --- |
| Run now | Add a new manual ticket. In Work items, select its work type first. |
| Redrive | Put exhausted work back into its original queue using the dead-letter copy. The original failure evidence remains. |
| Rerun | Create a new execution of completed or cancelled work. |
| Cancel | Stop waiting or retry-scheduled work. This does not interrupt an active attempt. |

Work-changing actions require admin-secret confirmation. Check the error and
business/provider evidence before redriving, particularly for payments.

Each log has its own filters. Clearing them keeps you on that tab and leaves
unrelated filters alone. Tabs and filters are recorded in the URL, so browser
back/forward works. The screen refreshes automatically every 30 seconds.

## The shortest version

**The API remembers the request. The queue holds the ticket. The worker does the
work. pg-boss organizes the process. PostgreSQL remembers the progress. The admin
screen lets you see and manage it.**

For deployment, retry settings, retention, module jobs and database-role details,
see the [background job operations runbook](docs/operations/background-jobs.md).
