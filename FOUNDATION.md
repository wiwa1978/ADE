# Foundation ownership and updates

This boilerplate incorporates the reusable foundation exported from WattsInsight version **1.3.0**, source commit **f4e77d5facf319aa43b705444ea4b08789639260** (the complete commit is recorded in `foundation-source.json`). Domain features have been replaced with the Notes example. `foundation-source.json` contains the **upstream export's original hashes**, not hashes rewritten to hide local adaptations.

## Ownership

Shared packages and API modules/routes/middleware are platform code. Product composition, frontend features, branding, marketing and translation additions belong to the application. Generic API composition machinery (`modules`, `features`, billing compilation, metering and product lifecycle contracts) remains platform code. An application must not make a generic package import its domain packages.

Root/app manifests, CI, deployment tooling, regression fixtures and migration handling were adapted for this repository. When an upstream release also changes these files, review and merge the conflict instead of replacing application dependencies or settings.

## Adopt another upstream release

Export a clean release from the WattsInsight repository with `bun run foundation:export /absolute/new/release --release`. In this repository:

```sh
bun run foundation:upgrade /absolute/path/to/this-project /absolute/new/release
bun run foundation:upgrade /absolute/path/to/this-project /absolute/new/release --apply
```

The first command only reports the plan. Apply updates only platform files that still match the recorded baseline. Application-owned files stay local. Resolve each reported conflict, inspect the result, and acknowledge it using `--resolved=relative/path`. Applied changes have backups under `.foundation-upgrades/`.

Never replace an applied migration journal or migration SQL. Translate upstream schema and custom trigger changes into an incremental migration for this repository. The backport's mapping is in `docs/backport-migrations.json`. If an upgrade reports a custom SQL extension change, implement and test the corresponding incremental SQL before passing `--migrations-reviewed`.

Run installation, architecture/billing checks, typechecks, lint, unit tests, PostgreSQL integration, browser tests and production builds after upgrading. No source repository Git history is required to run this starter.

## Platform contracts

Use `createMeteredRouteHandler` and `meteredOperationService` for paid work. Perform database mutations through the supplied transaction so debit, work and result commit together. Reusing a key with different input is rejected; a matching retry returns the saved receipt. External side effects require an outbox.

Account closure fences new purchases/refunds, resolves provider cancellation and archives minimal financial records before product erasure. Keep the account-deletion trigger: it captures receipts arriving during closure. Provider failures leave a retryable closure. Define retention and legal holds for the business before enabling production billing.

Use audited full-product access grants for an explicit administrative override. The entitlement service applies them across billing modes; callers must still enforce authentication and ownership.

See `billing-configuration.md` and `billing-operations.md` for details. Those documents describe shared mechanisms; use this repository's mapped migration filenames when interpreting upstream migration references.
