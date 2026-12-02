# Billing rollout and recovery

## Before deployment

Run `bun run test:ci`, PostgreSQL integration tests and authenticated browser tests. Build both frontends and verify the production containers.

Back up the target database and rehearse restore. Apply the existing platform/product lineages incrementally before deploying the new application. See `docs/backport-migrations.json` for this repository’s incremental platform migration mapping. Rolling application code back does not justify dropping these tables or financial evidence. Preserve the new migration journal entries.

## Configure a catalog

The Notes starter defines `Bronze` and `Silver` plans. Define your own stable business keys and capabilities. The API resolves provider IDs; the browser sees business keys and prices.

Configure offers, mode, per-feature costs, provider IDs, environment, brands and webhook ID in `apps/api/src/composition/product-billing.json`. See [the configuration guide](billing-configuration.md). Retired provider IDs map to stable plan keys through `payments.dodo.<environment>.historicalProductIds`. Live mode requires separate IDs and explicit `payments.liveApproved: true`. Credentials remain environment secrets.

Configure a dedicated Dodo webhook at `/payments/webhooks/dodo`. Its public ID belongs in `payments.dodo.<environment>.webhookId`; its signing secret is `DODO_PAYMENTS_WEBHOOK_SECRET` in the production GitHub environment. Deployment verifies its URL, lifecycle filters and signing key, refreshes the Azure secret, and sends a signed non-financial probe before enabling delivery. This creates no invoice, refund or recovery event. An API key alone does not configure webhook delivery.

Changing JSON does not create or reprice provider products. Checkout validates the live provider amount, currency, tax convention and cadence. The current Dodo subscription catalog uses its maximum 20-year term; review renewal before that limit approaches. Browser currency selection and provider-entered discount codes remain disabled in favor of the frozen quote.

Every Dodo checkout also retrieves each product and requires its `brand_id` to exactly match the active environment's configured brand for the selected billing mode, including every transaction basket line. A different, null or missing brand blocks checkout; correct the product/configuration rather than relying on a fallback brand. Brands control checkout branding, while the local billing JSON controls displayed packages. This runtime guard and its mocked tests do not verify your configured catalog against the Dodo account; perform that account review separately.

Preserve historical mappings before retiring old products. Keep original invoices' prices: reconciliation must not reprice previous purchases using today's catalog.

## Sandbox acceptance record

Use provider test payment instruments and dedicated test accounts. Record provider event IDs, local intent/invoice IDs and observed capability state for:

1. First monthly/yearly checkout, discount, tax and fully discounted invoice where supported.
2. Repeated click, same-key retry, different-key concurrent checkout and loss of the checkout HTTP response.
3. Payment webhook arriving before subscription activation and the reverse order.
4. Renewal success, failed renewal, recovery during grace and expiry of grace.
5. Cancellation at period end and account deletion with active or duplicate contracts.
6. Portal plan change in each direction, actual proration and the next recurring invoice.
7. Full refund pending/succeeded/failed, ambiguous response, concurrent requests, replayed failure from an older attempt and a final dispute loss.
8. Webhook signature failure, replay, recovery after downtime and reconciliation of an old invoice with a new refund/dispute.

The platform Chromium tests check authenticated browser integration without creating a payment. It is not a substitute for this record.

## Ambiguous checkout

A network error does not establish that the provider created nothing. The intent retains its idempotency key and `providerAttempted` marker. Old payable URLs are not automatically expired. Do not delete the row, clear the key, or mark it failed/expired merely to unblock a new checkout.

Inspect the provider checkout/payment/subscription using the local reference and owning customer. If payment exists, ingest/recover the verified event or reconcile the known contract. If the provider proves the checkout can no longer be paid, record the supporting evidence and perform a narrowly scoped, audited resolution. The currently exposed Dodo checkout status does not by itself prove session expiration; use provider support when necessary. An unresolved intent deliberately prevents another subscription purchase and final account erasure. One-off checkout follows the same rule: a provider-bound pending order retains its basket claim even after housekeeping. Only a claim with no associated order can expire automatically. The original verified payment converts the basket and fulfills the pending order.

## Refund and reconciliation

A settled charge remains `completed` while `refundStatus` is requested/pending/uncertain. An exclusive attempt ID and provider idempotency key own the refund. Only final provider confirmation reverses settlement. Credits and one-off orders use the same durable admission/attempt-matching mechanism: pending and uncertain responses remain claimed, and confirmed failure permits a new attempt with its own key. One-off consumption is fenced during a pending refund, and unresolved refunds in either mode block account erasure. The archive trigger preserves their refund references. An old failure cannot release a newer request. Partial subscription refunds are recorded by provider refund ID, amount and currency; concurrent/replayed events cannot exceed the invoice total. The full-refund API refuses invoices with prior partial refunds; issue any remaining partial amount through the provider and ingest its verified event. Resolve ambiguous outcomes with provider evidence. Do not issue a new refund for an uncertain attempt.

Use the existing reconciliation operation and its admin drift queue. Review unrepaired items as well as failed repairs; an acknowledged item is not proof that financial state was corrected. Subscription inventory includes old contracts, while payment/refund/dispute inventories use a 90-day window and bounded pagination. For longer downtime or older unresolved events, perform targeted provider review and verified webhook recovery; do not assume a clean window covers all history.

## Account closure and late events

Closure fences checkout/refund admission, inventories known customers, stops renewals and verifies cancellation. Pending financial work keeps the account in `closing`; retry after resolution. The user receives a conflict response rather than silent deletion. The archive trigger captures receipts committed before deletion, including those arriving while provider cancellation was running.

Subscription refund/dispute events arriving after deletion update the retained financial receipt directly, using provider/payment identity and a locked archive row. Scheduled reconciliation also finds these archived invoices. Their per-refund evidence survives the deletion trigger. They do not recreate the user. Unknown or ambiguous identities and amount/currency conflicts require operator investigation. Failed event ingestion remains visible in the webhook/recovery queue. Restrict archive access and choose a retention period for the actual business and jurisdiction; the code does not invent a legal retention duration.

## Testing configuration and deployment

Production currently serves a pre-customer test deployment. Production refuses to boot unless `ADMIN_PORTAL_TOTP_REQUIRED=true`; retain `payments.environment: "test_mode"` in the JSON. The MFA enforcement switch remains supported. An enrolled user's own two-factor login setting is separate from mandatory admin enrollment. Switch live billing only after the sandbox acceptance record is complete.

Both deployment workflows reconcile a pg-boss worker container alongside the API. It runs the same immutable image, secret references and managed identity, with its own process and health probes on port 8788. Native schedules, retries and durable queue state live in PostgreSQL's `pgboss` schema; no function synchronization or workflow-provider keys are required. See [background jobs](docs/operations/background-jobs.md) for cutover and recovery.

Finished images run HTTP/non-root smoke checks before push/deployment, with isolated networking and test-only API configuration. The API's unavailable-database readiness failure is checked explicitly. CI builds/tests the full API image; deployment checks each frontend's finished standalone runtime. Web and admin share an identical dependency layer; final production image builds still occur in deployment because they embed the deployed public URLs.

## Restore rehearsal

`TEST_DATABASE_URL=... PG_BIN_DIR=/path/to/postgres-client/bin bun run test:backup-restore` dumps a local test database and restores into a new disposable database. Use client tools matching the server major version. It compares every public table's row count and content checksum and executes the restored financial-archive trigger, then deletes the temporary database/archive. CI uses the PostgreSQL service container's matching tools via `POSTGRES_CONTAINER_ID`.

This verifies logical backup/restore behavior. Rehearse a point-in-time restore and alert delivery in your own Azure environment before production use. Local tests do not verify regional recovery or human acknowledgment.

## Observe the rollout

Verify health/readiness, a fresh login and ban, browser checkout preflight, scheduled jobs and recent successful runs in Admin Operations, webhook/recovery backlog and billing drift. Verify alert delivery to an actual operational destination. Monitor unresolved intents, refunds, account closures and job runs, not only HTTP error rates.

## Financial retention

Deletion stays disabled until the business supplies both `FINANCIAL_ARCHIVE_RETENTION_DAYS` and `FINANCIAL_ARCHIVE_RETENTION_POLICY`. Set them in the deployment configuration only after approval of the actual entity/jurisdiction policy. Use `bun apps/api/scripts/financial-retention.ts preview` first; `apply` deletes at most 100 eligible archived receipts per transaction. A daily job uses the same service. Existing accounts, unresolved billing, recent reversal activity and legal holds prevent deletion. `hold UUID REASON` and `release-hold UUID REASON` record the operator reason. Review the preview and preserve the chosen policy reference in the audit record.

## Scheduler and deployment health

A five-minute job emits counts for stale webhooks, refund/checkout uncertainty, reconciliation drift, closing accounts, unpublished events, overdue jobs and ready dead letters. Admin Operations also shows native pg-boss worker heartbeats and per-queue backlog. Product composition contributes its own checks. Azure alerts on an unhealthy latest result or no heartbeat in 20 minutes. Investigate the reported category; never clear financial claims just to make the alert green.

Application deployment compares with the application SHA recorded by the last successful `deploy` job. GitHub's workflow `head_sha` can be newer than the application CI commit, so the workflow records the actual image SHA in its run name. Historical runs without that evidence require one full deployment. CI failure or an earlier failed deployment cannot hide pending runtime changes. The template uses disposable GitHub-hosted runners; configure runner capacity for your own workload.

Local sandbox rehearsals can also deliver events to the deployed sandbox receiver when they share a provider business. Use a separate test business where available. If a rehearsal creates foreign-database deliveries, retain its exact event, user and subscription identifiers. Resolve only individually verified test events with no local account, archived account or financial ownership; retain the original payload and failure history with an explicit operator disposition. An unknown owner alone is never sufficient evidence to ignore a payment. Record the evidence and operator disposition for your own environment.
