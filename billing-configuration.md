# Configure billing in one file

Edit **`apps/api/src/composition/product-billing.json`**. This application-owned file is preserved by SaaS foundation upgrades. It controls the storefront mode, subscriptions, one-off products, shared credit wallet packages, feature costs, and public provider settings. Credentials remain secrets.

Run `bun run billing:check` after edits. Configuration is loaded at API startup; no hot reload is required. In Azure, commit and deploy the edited JSON with the API image: restarting an old immutable image cannot load a file from your laptop. Clients read the catalog from the API and do not require matching billing environment variables.

## The three modes

| Setting | Access policy |
| --- | --- |
| `"mode": "subscriptions"` | Subscription `includes` lists grant features. `inherits` adds another plan's features. |
| `"mode": "transactions"` | A settled one-off product grants its `includes` until refunded or reversed. |
| `"mode": "credits"` | Feature `credits` sets the charge for a successful use. **Zero is free**, even with no wallet balance. |

There is one active storefront. Switching modes does not cancel historical subscriptions, delete purchases, erase balances, or prevent processing their settlement/refund webhooks. Existing plan/product grants take precedence over a positive credit cost. A historical wallet can still fund positive-cost features after the storefront changes. A zero cost only grants free access in credits mode; it does not bypass subscription or transaction gates.

`"enabled": false` disables checkout; it does not make paid features free. `"developmentBypass": true` grants all capabilities only with `NODE_ENV=development`; other environments reject it at startup. Keep it false in production.

## Full access for an owner or test account

In the admin app, open **Users → the account → Full product access**, enable the switch, enter the existing admin secret, and save. Refresh the product app to reload its capabilities. Disable it the same way when testing normal purchases or credit deductions. No billing JSON edit, new environment variable, reboot, or payment-provider subscription is required.

The generic `user.full_product_access` column is a non-null boolean defaulting to `false`, independent of the user's role. The central capability resolver reads it from the database on each resolution and grants every registered product capability, including future features, across all storefront modes. Feature usage does not debit credits or consume one-off entitlements while enabled. Existing subscriptions continue billing; this setting does not cancel or fabricate financial records.

Changes require the existing admin session/allowlist policy and admin secret, are blocked during impersonation, and commit atomically with the before/after audit record. Normal users cannot set the flag through profile updates. Authentication, data ownership, account closure, feature registration and operational limits still apply. Revocation takes effect on new checks; it does not cancel work already authorized. An account being closed cannot receive an access change.

## Feature costs and includes

For the starter Notes features, edit the JSON:

```json
"features": {
  "notes.read": { "name": "Read notes", "free": "Every signed-in account" },
  "notes.preview": { "name": "Preview a note", "credits": 1 },
  "notes.export": { "name": "Export a note", "credits": 3 }
}
```

The Notes routes already use atomic metered handlers. Billing checkout starts disabled; these costs illustrate access policy, not an inherited payment setup. Register a new feature's endpoint integration before configuring a positive cost.

## Credit packages share one wallet

Starter/Advanced/Pro/Max add 5/10/25/50 credits respectively. Packages can have bonuses and arbitrary business keys. Buying 5 and 10 adds 15 credits to the same balance. A feature costing 2 then leaves 13, irrespective of which package supplied the credits.

Packages deliberately have **no `includes`**: the features with a `credits` property are the shared set. Subscription and transaction products do have `includes`, because they sell named access. `maxCredits` limits discretionary grants, package sizes and individual feature costs; verified paid purchases are still honored if their combined balance exceeds that limit. No automatic expiration or recurring credit grants are configured.

## What a positive charge buys

- A **successful action request** costs the feature's configured amount. Some features own several actions (for example, route planning and route import). Each action is a separate use.
- A **page/read request** buys its saved result for that path and filters. Reopening that same result is free, including after the wallet reaches zero. An explicit refresh requests fresh results and asks for payment again. Different filters or records are separate results.
- **Zero-cost reads** return current data without a prompt or debit.
- Browsing, prefetching, background sync, or having an affordable balance does not authorize a debit. Web/mobile ask for confirmation before a positive-cost request. Embedded dashboard data and workers require a grant, not just a wallet balance.
- A failed synchronous operation rolls back its debit, product database writes and queued outbox events. Repeating an approved request reuses its idempotency key and returns its original result. Reusing that key for different input is refused.
- AI briefing/activity analysis must return a ready result before a credit debit commits. A pending/unavailable result is not charged. A queued device delivery purchases queue acceptance; the device/provider's later success is reported separately.

Saved results are snapshots, so they may not include later edits or synchronization until refreshed. Keep ordinary management/navigation features at zero if you do not want customers to pay for each underlying action. Use positive costs for the features you actually want to meter.

The mobile app provides separate refresh buttons for Progress, Training, Routes and activity detail results. Opening a screen or pulling down to reopen its saved results does not request a new purchase; use the specific result's refresh button for fresh data. Any positive cost is confirmed before submission, while zero-cost and already entitled reads refresh directly. The existing Fitness/history/calendar pull-to-refresh also requests fresh data with the same confirmation flow. These controls require an updated mobile build; deploying the Azure containers does not update an installed native app.

## Public provider configuration

`payments.provider` is currently `dodo`. Put the active environment, per-environment brands and webhook ID in the same JSON:

```json
"payments": {
  "provider": "dodo", "environment": "test_mode", "liveApproved": false,
  "dodo": {
    "test_mode": {
      "brands": { "subscriptions": "brnd_Example", "credits": "brnd_ExampleCredits", "transactions": "brnd_ExampleOrders" },
      "webhookId": "ep_Example",
      "historicalProductIds": {}
    },
    "live_mode": { "brands": {}, "historicalProductIds": {} }
  }
}
```

For live billing, configure separate live products/brands/webhook, set `payments.environment` to `live_mode`, and explicitly set `liveApproved` to true. Each offer can bind both environments:

```json
"providerProductIds": { "dodo": { "test_mode": "pdt_Sandbox", "live_mode": "pdt_Live" } }
```

A plain string product ID is sandbox-only; it never silently becomes a live ID. Missing active-mode products/brands fail validation. Historical mappings are old product IDs → current plan keys, retained while old contracts exist. Never repurpose a stable business key for an unrelated product.

Only secrets remain in environment/Key Vault: `DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_SECRET`, and the operational `BILLING_RECONCILIATION_SECRET`. The old provider, environment, brand, product-binding and development-bypass environment overrides are no longer read.

Prices use integer minor units (500 = EUR 5.00). Provider products must match JSON prices/currency/interval/tax convention. Editing this file does not create or reprice products at Dodo. Checkout resolves IDs on the server and verifies the live provider contract. Frozen checkout terms determine later fulfillment, even if policy changes meanwhile.

Brand IDs select checkout branding, not the displayed packages: names, prices, credit amounts and product bindings come from the local billing JSON. Before creating any Dodo checkout (test or live), the API retrieves every product, including each transaction basket line, and requires its `brand_id` to exactly match the configured brand for that billing mode in the active environment. Different, null or missing brands block checkout without a fallback. Live price, currency, archived status, tax, discount, payment-type and subscription-term checks remain in place.

This runtime safeguard does not certify that your configured catalog matches your Dodo account. Review the products and brands in the correct Dodo environment separately before enabling payments; local validation and mocked regression tests do not perform that account verification.

## Reusable foundation and new features

Policy belongs in the product JSON; endpoint ownership remains in `product-features.ts`. A newly developed feature must register its actual endpoints and use a transactional handler. Use `createMeteredRouteHandler` directly, as the Notes foundation does, or `createMeteredHttpHandler` with its own transaction binding.

The generic executor owns authorization, atomic debit, idempotency, result persistence and replay. Products bind their database work to the request transaction and send asynchronous events through an outbox. HTTP result persistence is bounded at 8 MiB; oversized results roll back without charging. Third-party effects cannot participate in a PostgreSQL transaction: queued effects use the outbox; existing provider upserts/deletes use stable external IDs so a retry is safe. Provider availability and later asynchronous delivery still require operational monitoring.

Do not deduct credits in one browser request and perform work in another. UI checks are hints; server handlers enforce access. The JSON Schema provides editor completion and startup rejects invalid policy. CI covers compilation, endpoint coverage, payments/webhooks, real PostgreSQL concurrency/rollback, and export/upgrade of the separate Notes application.
