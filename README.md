# Single-tenant SaaS boilerplate

A product-neutral SaaS foundation with a Hono API, Next.js customer and admin applications, PostgreSQL/Drizzle, Better Auth, and Dodo billing. The starter product is a small Notes API. Replace it through the composition modules while keeping platform packages reusable.

## Start a new project

1. Create a repository from this template or copy the tracked files into a new repository. Exclude `.git`, local `.env` files, `node_modules`, build output, logs, and `.foundation-upgrades`.
2. Install Bun 1.3.9 (the pinned CI/container version), then run `bun install --frozen-lockfile`.
3. Copy `apps/{api,web,admin}/.env.example` to each application's `.env`. Create a **new database**, use your own URLs, and generate unique authentication secrets.
4. Apply the committed migration chain: `MIGRATION_DATABASE_URL=postgresql://... bun run db:migrate`. Do not generate a replacement baseline over an existing database.
5. Run `bun run dev` for API `8787`, worker health `8788`, web `3100`, and admin `3101`. The worker executes Postgres-backed scheduled and event-driven jobs; no external scheduler is required. Privacy exports support Azure Blob, S3-compatible storage, or local Azurite; email needs Resend configuration.
6. Run `bun run typecheck`, `bun run lint:strict`, and `bun run test` before adding product features.

The committed migration chain supports both a new database and an upgrade of the original boilerplate. Historical migrations `0000`–`0025` are unchanged. New migrations contain only platform tables. An obsolete exam placeholder is removed only if empty; a derivative that put real data in it must first move that table into its own product migration lineage.

New to background jobs? Read [Workers, queues and pg-boss: the simple explanation](worker-description.md) for the philosophy, startup commands, common warnings and a tour of the Operations UI.

Porting these improvements to another repository? Use the [coding-agent handoff](foundation-agent-handoff.md) for pg-boss, Operations, themes, date/time preferences, migration/deployment wiring, and multitenant adaptation requirements.

## Add your product

- API identity, schema extension, routes, capabilities, settings, metrics and lifecycle hooks belong in `apps/api/src/composition/product-*.ts`.
- Offers and feature access belong in `apps/api/src/composition/product-billing.json`.
- Customer and administrator routes/navigation belong in `apps/{web,admin}/src/composition/product*.ts` and product `features` directories.
- Rename the Notes landing page, logo, metadata and application names. Shared login, billing, settings and admin translations are provided in English, Dutch and French.
- Keep domain packages separate from `packages/{auth-*,contracts,email-core,frontend-shared,module-contracts,payments-core,platform-db}`. Add product database migrations in a separate lineage; do not import product packages into shared packages.

The Notes API demonstrates authenticated reads and atomic metered operations at `/api/v1/notes`, `/api/v1/notes/preview`, and `/api/v1/notes/export`. A retried operation returns its saved result without charging twice. Replace the example with your own domain; no WattsInsight training, integrations, maps, mobile application, data or provider credentials are included.

## Billing

The customer **Billing Portal**, available from the user dropdown at `/billing`,
shows recent orders, entitlements, credit purchases and credit activity in every
billing mode, including when sales are disabled. Existing subscriptions and their
payment history remain visible as well. Catalogs, baskets and checkout stay gated
by the active sales mode; viewing history does not enable purchasing. Receipts
and invoice downloads are scoped to the signed-in user.

Billing is **disabled by default**. The Notes JSON contains example offers without provider IDs. Configure your own offers, feature costs, Dodo environment, brands, product IDs, webhook ID and live approval in `apps/api/src/composition/product-billing.json`, not GitHub variables. Credentials remain environment secrets. Run `bun run billing:check` and `bun scripts/validate-payment-configuration.ts` before enabling payments.

See [billing configuration](billing-configuration.md) and [billing operations](billing-operations.md) for catalog validation, idempotent checkout, refunds, reconciliation, metering and account closure. Financial archive retention requires an explicit business policy before production use.

## Appearance

Both apps offer **Settings > Appearance** (also available at the localized
`/settings/appearance` URL). Choose from 18 theme families, each with light and
dark palettes (36 variants): Monokai, GitHub, Anthropic, Tokyo, Classic,
Solarized, Ocean, Forest, Catppuccin, Rosé Pine, Lavender, Peach, Sandstone,
Nord, Dracula, Gruvbox, One, and Midnight. Display mode can also follow the
system. Catppuccin switches between Latte and Mocha, Tokyo between Day and Night,
and Rosé Pine includes Dawn in light mode. The gallery includes larger previews,
localized descriptions, and a selection indicator. Theme previews use the same
palette as the application, including navigation, forms, dialogs, and charts.
Anthropic is the default; existing light/dark/system preferences are retained.
Changes apply immediately and persist in browser storage, with updates synced
between tabs on the same origin. These are device/browser preferences, not
account preferences; the customer and admin origins keep separate choices.

## Date and time preferences

In **Settings > Profile > Date and time**, each user can choose day/month/year,
month/day/year, or ISO-style year-month-day dates, independently of a 12-hour or
24-hour clock. Preferences are saved to the account and shared by the main site
and admin. Existing accounts default to day/month/year and a 24-hour clock.
Run `bun run db:migrate` with migration credentials before deploying this change.

Displayed timestamps use the device's time zone; date-only values keep their
calendar day. Stored timestamps, API/JSON records, exports, cron time zones, and
native browser date/time input values remain machine-readable and unchanged.
Relative labels such as "5 minutes ago" remain relative.

Contributors should use `DateTime` or `useDateTime` from
`@platform/frontend-shared/date-time` for displayed dates, including table cells,
chart axes, tooltips, and date-picker summaries. The pure
`createDateTimeFormatter` in `@platform/frontend-shared/date-time-format` is
available for non-React code with explicit preferences and time zone. Do not
introduce ad-hoc US/browser-locale date formatting.

## Login domains and support error codes

Use the configured canonical public URLs for sign-in. The API's `/login` and
`/en|nl|fr/login` browser aliases redirect to the customer app; ordinary API
routes and health probes are unchanged. Keep API CORS origins, Better Auth
trusted origins and cookie settings aligned with the canonical frontend domains.
Adding CORS origins alone does not solve cross-site cookies.

User-facing errors include a bracketed category, for example `[NETWORK_ERROR]`
or `[INVALID_CREDENTIALS]`. API failures can also include `[API-request-id]`:
this identifies an individual request, not an error category. Rendering failures
can include a Next.js digest. Administrators can use **Admin > Error codes**
to search codes, meanings and troubleshooting guidance, then follow the Logs
link. The technical catalog is English; navigation and controls are localized.
Log search filters the latest 200 entries of the selected daily file; it is not
a historical, cross-file search. Browser/CORS failures may never reach the API
or its client-log endpoint.

Contributors: register stable codes and guidance in
`packages/contracts/src/wire/common/error-codes.ts`. Use the shared `toast`
from `@platform/frontend-shared/toast`, and `formatErrorMessage` / `errorContent`
from `@platform/frontend-shared/errors` for custom inline errors. Standard
destructive alerts and form messages already append codes. Preserve localized
text, specific known codes and request references. `OPERATION_FAILED` is an
explicit fallback, not a claim to know the exact cause. Never expose internal
exceptions, passwords or tokens in a user-facing message or log context.

## Verification

```sh
bun run test:ci
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/saas_test bun run test:integration:postgres
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/saas_test bun run test:e2e:admin:system
```

`bun run check:secrets` is also available on its own. It rejects tracked environment files (other than `.env.example`) and high-confidence credential signatures without echoing suspected values.

Database tests require a **disposable database whose name includes `test`**. They create and remove fixtures. Set the API/web/admin test environment using the examples in `.github/workflows/test.yml`. Payment tests use synthetic provider IDs from `apps/api/tests/support/billing-catalog.json`; they do not require a payment account.

CI checks architecture, dependencies, billing configuration, types, lint, coverage, PostgreSQL integration and authenticated browser flows. It also builds affected production containers and checks their runtime isolation. `bun run test:backup-restore` rehearses PostgreSQL backup restoration into a separate disposable database (use `PG_BIN_DIR` for local PostgreSQL tools or `POSTGRES_CONTAINER_ID` for a container).

To check an existing deployment's password login and server-rendered dashboard, run
`PLAYWRIGHT_BASE_URL=https://web.example.com bun run test:e2e:web -- tests/e2e/authenticated.spec.ts`
after securely setting `E2E_WEB_EMAIL` and `E2E_WEB_PASSWORD` in the environment.
Use a dedicated test account; the test signs in and loads and reloads the dashboard.
The deployment must already be running, and its browser-facing API and cookie configuration must be valid.

CI cancels superseded runs for the same pull request and preserves `main` runs. Tests run before the scoped container-image builds so failures do not spend time building images; successful runs verify every affected image.

The optional Azure Blob storage adapter uses Azure Identity; the pinned MSAL override is retained for that adapter. It is not part of the Coolify deployment path.

## Development deployment

Pushes to `main` trigger the Coolify development stack; the `dev` branch does not trigger a competing deployment. The GitHub workflow updates the configured Coolify application to the pushed commit and verifies the deployment. Set `DEV_PUBLIC_WEB_URL`, `DEV_PUBLIC_ADMIN_URL`, and `DEV_PUBLIC_API_URL` to the canonical public hostnames. If Cloudflare Access protects those hosts, the workflow accepts its login redirect as a reachable protected endpoint; Coolify's deployment status remains the origin deployment check.

Set `APP_URL` and `NEXT_PUBLIC_APP_URL` to the same canonical web origin (scheme and hostname, without a path or trailing slash). Coolify passes `APP_URL` to the ADE runtime so that authenticated workspace actions such as creating chats are accepted from the web app.

The repository no longer provisions or deploys an Azure production environment. Production hosting and operational procedures must be configured outside these workflows before use. PostgreSQL, email/payment providers, and private privacy-export object storage remain external service requirements. Privacy exports support Azure Blob and S3-compatible storage; local development can use Azurite via `AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING`. S3 configuration uses `PRIVACY_EXPORT_STORAGE_PROVIDER=s3`, `S3_PRIVACY_EXPORT_BUCKET`, and `S3_PRIVACY_EXPORT_REGION`; set `S3_PRIVACY_EXPORT_ENDPOINT` and `S3_PRIVACY_EXPORT_FORCE_PATH_STYLE=true` when required. Switching providers does not copy outstanding exports: migrate their objects or let them expire before switching.

Background execution uses **pg-boss**, backed only by PostgreSQL, with a dedicated worker and native queue/dead-letter/worker views in Admin Operations. See [background job operations](docs/operations/background-jobs.md) for deployment, retries, manual redrive, module jobs, database-role separation and the one-time cutover. `bun run db:migrate` applies both application and native pg-boss migrations.

## Upstream improvements

This repository backports the WattsInsight SaaS foundation at source commit `f4e77d5`, foundation version `1.3.0`. [FOUNDATION.md](FOUNDATION.md) explains ownership and future upgrades. [Backport notes](docs/foundation-backport.md) record migration mappings, adaptations and validation.
