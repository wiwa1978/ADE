# WattsInsight foundation backport

The reusable foundation from source commit `f4e77d5facf319aa43b705444ea4b08789639260` (release `1.3.0`) replaces the platform in original boilerplate commit `13d9a3891f609e98a015ae83671bd03ea4790d85`.

## Included

- Product composition contracts, separate platform database ownership, versioned exports and safe foundation upgrade tooling.
- Authentication validation, immediate account-state enforcement, credential throttling, origin checks, production CSP nonces, and shared account settings UI.
- One product-owned billing JSON, provider catalog validation, idempotent checkout, webhook deduplication/order handling, refunds and disputes, durable reconciliation, subscription grace periods, and atomic metered operation receipts.
- Account closure fences, financial archives and deletion triggers, legal holds and retention policy controls, and audited full-product access administration.
- Dynamic customer billing catalogs, shared schema validation, admin finance/operations screens, responsive layouts and English/Dutch/French platform translations.
- Dependency security updates, production container isolation, deployment scope from the last successful application release, managed-identity storage, operational alerts, scheduler/webhook verification, backup restoration, and expanded tests.

## Adaptations

The source foundation exporter produced the starting copy. Notes replaces the complete sports product: API/web/admin composition, catalog, branding and marketing. No sports integrations, training tables, maps, mobile app, provider account identifiers, local credentials, build output or production release records are copied. Billing is disabled until a new project supplies its own provider configuration. Production workflows support this disabled state and use neutral resource defaults and GitHub-hosted runners.

Generic tests and deployment tooling omitted by the exporter were added separately. Payment regressions use synthetic offers under `apps/api/tests/support`, independent of a project's active catalog. Browser tests create a temporary application copy, install its pinned dependencies, and substitute the synthetic catalog there; the real application config and local environment files are not modified.

All original migrations and snapshots remain byte-for-byte unchanged. The original journal keeps its first 26 entries and appends 16 platform migrations. The operational-events table was extracted from a mixed source migration; source training migrations are excluded. An empty historical exam placeholder is removed with a guard that refuses to delete real data. Current schema metadata supports future generation. Old generic `jobs` and `job_runs` tables remain intact as historical platform data.

See [migration mapping](backport-migrations.json) and [original file hashes](backport-original-migrations.json). The source export manifest retains the real upstream hashes so future upgrades identify these repository-specific adaptations as conflicts requiring review.

## Verification

- Full `test:ci`: dependency audit (zero advisories), architecture/billing/workflow checks, all package/application/script types, strict frontend lint and coverage thresholds passed.
- 1,234 unit/functional tests passed, including three regressions for migration preservation and product isolation.
- 108 PostgreSQL integration tests passed.
- All five authenticated Chromium journeys passed: admin layout, billing reconciliation, subscription finance screens, non-admin rejection and granting/revoking full product access.
- Existing-database upgrade rehearsal: all 26 old migration records, existing account and 23-credit wallet preserved after all 42 migrations; repeated migration is a no-op.
- Backup/restore: all 43 public tables, row counts and checksums matched; the financial archive trigger executed after restore.
- Both Next.js production builds passed. Schema generation reported no changes against the committed final snapshot.
- API Docker image built using pinned Bun 1.3.9; isolated non-root HTTP smoke passed.

The verification used disposable local databases and synthetic credentials. Production Azure resources, real payment accounts and existing application databases were not changed. Native builds ran with local Bun 1.4.2; the API container additionally verified Bun 1.3.9 and the frozen lockfile.
