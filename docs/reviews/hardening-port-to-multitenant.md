# Hardening & Cleanup Porting Guide: SingleTenant → MultiTenant

This guide lists every change made during the 3-phase security hardening, dead-code purge, and structural refactoring in `Boilerplate-SingleTenant-Hono`, annotated with **MultiTenant-specific cautions** so a dedicated session in `Boilerplate-MultiTenant-Hono` can apply and verify them safely.

> **Important MultiTenant Differences to Preserve**
> - **DO NOT delete `backend-topbar-organizationswitcher.tsx` in MultiTenant!** Unlike SingleTenant (where it was a 32-line dead icon stub), MultiTenant's `backend-topbar-organizationswitcher.tsx` (~4.2 KB) is the real organization switcher. Keep it wired in `backend-topbar.tsx`.
> - **Preserve `apps/api/src/routes/organizations.ts` and `test-support.ts`** (and any organization/tenant-scoped routes inside `admin.ts`, `me.ts`, and `request-guardrails.ts`).
> - **Preserve `TENANCY_MODE` / `NEXT_PUBLIC_TENANCY_MODE`** env variables in `env.ts`, `proxy.ts`, Dockerfiles, and `docker-compose.coolify.yml`.
> - Inspect `apps/api/src/routes/test-support.ts` in MultiTenant as well—ensure it is strictly gated to non-production (`NODE_ENV !== "production"` or `NODE_ENV === "test"`).

---

## Phase 1: Security Hardening & Confirmed Bugs

### 1.1 Block Impersonated Self-Service Mutations on `/admin-auth/*`
- **Files:** `apps/api/src/platform-app.ts`, `apps/api/src/bootstrap.ts`, `apps/api/tests/app.authz.functional.test.ts`
- **Changes:**
  1. In `platform-app.ts`, add `impersonationAllowedAdminAuthMutations = new Set(["/admin-auth/admin/stop-impersonating", "/admin-auth/sign-out"])`.
  2. Add middleware `blockImpersonatedAdminAuthSelfService` mounted via `app.use("/admin-auth/*", blockImpersonatedAdminAuthSelfService)` directly before `app.route("/admin-auth", services.adminAuthModule.router)`. For unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) not in the allowlist, call `services.adminAuthModule.auth.api.getSession({ headers: c.req.raw.headers, query: { disableCookieCache: true } })` and return `forbidden(c, "Account mutations are blocked while impersonating another user.")` when `isImpersonatedSession(sessionResult?.session)` is true.
  3. In `bootstrap.ts`, pass `impersonationSessionDuration: 60 * 60` to Better Auth's `admin(...)` plugin.
  4. In `apps/api/tests/app.authz.functional.test.ts`, assert `POST /admin-auth/delete-user` returns `403` while impersonating, while `POST /admin-auth/sign-out` and `POST /admin-auth/admin/stop-impersonating` return `200`.

### 1.2 Harden Admin Auth Realm (Disable Open Sign-Up & Social Login)
- **File:** `apps/api/src/bootstrap.ts`
- **Changes:**
  1. In `createBetterAuthOptions(realmConfig)`:
     - Set `emailAndPassword.disableSignUp: !realmConfig.includePublicPlugins`
     - Set `socialProviders: realmConfig.includePublicPlugins ? buildSocialProviders(env, authConfig) : {}`
  2. Remove duplicate `createDodoPaymentProvider(...)` call by instantiating `const dodoPaymentProvider = createDodoPaymentProvider(...)` once and passing it to both args of `createPaymentProviderRegistry(dodoPaymentProvider, [dodoPaymentProvider, createStripePaymentProvider()])`.

### 1.3 Mobile Refresh-Token Reuse Detection & Chain Revocation
- **Files:** `packages/auth-core/src/types.ts`, `packages/auth-core/src/create-auth-module.ts`, `apps/api/src/bootstrap.ts`, `apps/api/tests/auth-core/mobile-token.route.test.ts`
- **Changes:**
  1. In `packages/auth-core/src/types.ts`, add optional methods on `refreshTokens`:
     - `findByHash?: (tokenHash: string) => Promise<{ userId: string; expiresAt: Date; revokedAt: Date | null; replacedByTokenHash: string | null } | null>;`
     - `revokeAllForUser?: (userId: string) => Promise<void>;`
  2. In `packages/auth-core/src/create-auth-module.ts` (`POST /refresh`):
     - When `findByHash` is provided, look up the token regardless of `revokedAt`.
     - If `record.revokedAt` is set and `record.replacedByTokenHash` is non-null, call `await options.refreshTokens.revokeAllForUser?.(record.userId)` and return `reusedRefreshTokenResponse(c)`.
     - If `record.revokedAt` is set (without replacement) or `record.expiresAt <= new Date()`, return `invalidRefreshTokenResponse(c)`.
     - If `rotate(...)` returns `false`, also call `await options.refreshTokens.revokeAllForUser?.(activeToken.userId)` before returning `reusedRefreshTokenResponse(c)`.
  3. In `apps/api/src/bootstrap.ts`, implement `findByHash` and `revokeAllForUser` against `mobileRefreshToken`.
  4. Add regression tests in `apps/api/tests/auth-core/mobile-token.route.test.ts`.

### 1.4 Fix Broken `stopAdminImpersonation` Route Path
- **Files:** `apps/web/src/lib/api/admin.ts`, `packages/contracts/src/ts/api/routes.ts`, `apps/api/src/openapi.ts`, `apps/api/tests/app.functional.test.ts`
- **Changes:**
  - Change `/auth/admin/stop-impersonating` → `/admin-auth/admin/stop-impersonating` in all four places (`extractRouterRoutes("auth.ts", "/admin-auth")` in `app.functional.test.ts`).

### 1.5 Unify `authAdditionalUserFields`
- **File:** `packages/auth-core/src/additional-fields.ts`
- **Changes:**
  - Replace the duplicate object definition with:
    `export { authAdditionalUserFields, type AuthAdditionalUserFields } from "@platform/auth-shared";`
  - Verify `dateFormat` and `timeFormat` are now included in the server-side `authAdditionalUserFields`.

### 1.6 Fail-Closed Env, Crypto, Readiness, Docs & CSP Hardening
- **`apps/api/src/env.ts`:**
  - Change `NODE_ENV` default from `"development"` to `"production"`.
  - In production `superRefine`, reject `value.JWT_SECRET === value.BETTER_AUTH_SECRET`.
- **`packages/auth-core/src/token-service.ts`:**
  - Pass `algorithms: ["HS256"]` to `jwtVerify(...)`.
- **`apps/api/src/routes/system.ts`:**
  - In `/ready`, return only `{ id, required, status }` for each module check—strip `detail` / raw `error.message` from unauthenticated output.
- **`apps/api/src/routes/docs.ts` & `apps/api/src/middleware/security-headers.ts`:**
  - Protect `/openapi.json`, `/api/openapi.json`, `/docs`, `/api/docs` with `services.adminAuthModule.requireAuth, services.adminAuthModule.requireAdminAccess` in production.
  - Return `c.notFound()` for HTML `/docs` and `/api/docs` in production so third-party CDN scripts (Scalar/Swagger) are never served on the production API origin.
  - Include `path === "/docs"` in `buildCsp` (`security-headers.ts`) so local/dev Scalar UI works under CSP.
- **`apps/api/src/middleware/request-guardrails.ts`:**
  - Add JSON content-type checks (`jsonBodyRoutes`) and rate-limit/body-size rules (`routeGuardrails`) for admin mutations missing them:
    - `PUT/DELETE /admin/application-settings/setting`
    - `PUT /admin/emails/layout`, `PUT /admin/emails/templates/:key`, `POST /admin/emails/templates/:key/{preview,test}`
    - `POST /admin/users/{set-role,unban,revoke-sessions}`
    - `POST /admin/billing/reconciliation/:issueId/{acknowledge,reopen}`
    - `POST/PATCH/DELETE /admin/discounts*`
    - `POST/PATCH /admin/vouchers*`
  - **MultiTenant check:** Also verify organization mutation endpoints under `/organizations/*` and `/admin/organizations/*` have appropriate guardrails!
  - Update `apps/api/tests/app.authz.functional.test.ts` if any email management authz tests omit `content-type: application/json` on `PUT`/`POST`.
- **`apps/api/src/modules/api-keys/service.ts` & `apps/api/src/routes/me.ts`:**
  - Export `MAX_ACTIVE_API_KEYS_PER_USER = 25`, `DEFAULT_API_KEY_TTL_MS = 365 * 24 * 60 * 60 * 1000`, and `ApiKeyLimitReachedError`.
  - Default `expiresAt` to 1 year when omitted; reject with `ApiKeyLimitReachedError` (`409` in `routes/me.ts`) when active keys `>= 25`.
- **`apps/admin/src/proxy.ts`:**
  - Add `...(isProduction ? ["upgrade-insecure-requests"] : [])` to match `apps/web/src/proxy.ts` (covered by shared helper in Phase 3).
- **Regression tests:** Add tests in `apps/api/tests/security/audit-2026-10-30-regressions.test.ts`, `apps/api/tests/modules/api-keys.test.ts`, and `apps/api/tests/middleware/security-headers.test.ts`.

---

## Phase 2: Slop & Dead Code Purge

### 2.1 Delete Dead / Junk Files (Verify Each Exists & Is Unused in MultiTenant First)
Check with `rg` before deleting each file in MultiTenant:
- `apps/web/src/app/globals copy.css` (Finder copy)
- `apps/web/src/config/ai.ts`, `apps/admin/src/config/ai.ts`
- `apps/web/src/config/discounts.ts`, `apps/admin/src/config/discounts.ts`
- `apps/web/src/config/frontend-features.ts`, `apps/admin/src/config/frontend-features.ts`
- `apps/web/src/config/frontend-footer.ts`, `apps/admin/src/config/frontend-footer.ts`
- `apps/web/src/lib/api/openapi-client.ts`, `apps/web/src/lib/api/openapi-types.ts`
- `apps/admin/src/lib/api/openapi-client.ts`, `apps/admin/src/lib/api/openapi-types.ts`
- `apps/web/src/components/layout/backend/dashboard/stats-cards.tsx`
- `apps/admin/src/components/layout/backend/dashboard/{stats-cards,header,recent-activity}.tsx`
- `apps/admin/src/app/[locale]/(backend)/dashboard/client-wrapper.tsx`
- `apps/web/src/components/layout/backend/shared/backend-topbar-search.tsx`, `apps/admin/src/components/layout/backend/shared/backend-topbar-search.tsx` (if unwired placeholder)
- `apps/admin/src/components/layout/backend/shared/backend-topbar-appswitcher.tsx` (and in `apps/web`, make `backend-topbar-appswitcher.tsx` return `null` as a clean product hook instead of rendering a dead button)
- `apps/web/src/messages/messages.test.ts`, `apps/admin/src/messages/messages.test.ts` (ensure `apps/admin/tests/messages.test.ts` runs the `messageShape` parity check across locales)
- **KEEP in MultiTenant:** `backend-topbar-organizationswitcher.tsx` (check both `web` and `admin` — keep wherever real org switching is implemented).

### 2.2 Config, Compose, and Script Hygiene
- **`packages/auth-shared/src/config.ts`:** Remove unused `adminPortalTotpRequired: true` (keep `allowBackupCodeRegeneration: true`, which is used by `two-factor-card.tsx`).
- **`docker-compose.coolify.yml`:** Remove hardcoded personal domain fallback `.dev.wauters.dev` from `COOKIE_DOMAIN: ${COOKIE_DOMAIN:-}`.
- **`scripts/check-secrets.ts`:** Catch `ENOENT` when reading tracked files so unstaged deletions don't abort the scan.

### 2.3 Replace Hardcoded UI Strings & Currency with `next-intl`
- **`apps/web/src/components/layout/backend/dashboard/PlatformDashboard.tsx` & `apps/web/src/messages/{en,nl,fr}.json`:**
  - Format revenue via `Intl.NumberFormat(locale, { style: "currency", currency })` instead of hardcoded `€`.
  - Add keys `admin.billing.stats.totalCreditsPurchasedBreakdown` and `admin.billing.stats.totalRevenueAcrossPurchases` in `en.json`, `nl.json`, `fr.json`.
- **`apps/admin/src/app/[locale]/(frontend)/(auth)/login/page.tsx` & `apps/admin/src/messages/{en,nl,fr}.json`:**
  - Add `auth.login.totpInvalid`, `auth.login.totpHeading`, `auth.login.totpDescription` across `en.json`, `nl.json`, `fr.json` and use `t(...)` in `login/page.tsx`.

---

## Phase 3: Structural Refactoring & Deduplication

### 3.1 Shared API Utility Module (`apps/api/src/lib/utils.ts`)
- Create `apps/api/src/lib/utils.ts` exporting: `isRecord`, `safeCompare`, `normalizeLimit`, `normalizeOffset`, `escapeLikePattern`, `isoDate`.
- Add unit tests in `apps/api/tests/lib/utils.test.ts`.
- Deduplicate and update callers across:
  - `apps/api/src/modules/admin/service.ts`
  - `apps/api/src/routes/payments.ts`
  - `apps/api/src/routes/auth.ts`
  - `apps/api/src/routes/admin-operations.ts`
  - `apps/api/src/routes/admin-webhooks.ts`
  - `apps/api/src/modules/discounts/service.ts`
  - `apps/api/src/modules/vouchers/service.ts`
  - `apps/api/src/modules/notifications/service.ts`
  - `apps/api/src/modules/billing/subscription-service.ts`
  - `apps/api/src/modules/billing/subscription-finance-dashboard-service.ts`
  - `apps/api/src/modules/operations/operational-events.ts`
- Escape `LIKE`/`ILIKE` patterns with `escapeLikePattern(...)` and replace case-sensitive `like(user.email, ...)` with `ilike(user.email, ...)`.

### 3.2 Query & Performance Fixes
- **`apps/api/src/modules/admin/service.ts`:**
  - Remove all `sql.raw` calls by using a typed `dateTruncPeriod(unit, column)` helper with explicit `DATE_TRUNC('day'|'week'|'month'|'year', ...)` branches.
  - Collapse `getDashboardStats()` from 15 separate `COUNT(*)` queries into 3 conditional-aggregation queries (`COUNT(*) FILTER (WHERE ...)`), one per table (`user`, `credit_purchases`, `credit_transactions`). **Important for `postgres-js` + Drizzle:** wrap `Date` values inside raw `sql\`...\`` templates with `sql.param(date, table.createdAt)` so Drizzle maps the `Date` through the column driver encoder instead of passing a raw `Date` object to `postgres-js`.
- **`apps/api/src/modules/discounts/service.ts`:**
  - Replace N+1 per-row `refreshDiscountStatus` calls inside `getDiscounts()` with batched `refreshDiscountStatuses()` (grouping stale rows by target status into at most 1–3 bulk `UPDATE ... WHERE id IN (...)` queries).
- **`apps/api/src/modules/notifications/service.ts`:**
  - Replace unbounded `SELECT id FROM "user"` inside `sendNotificationToAllUsers` with keyset-paginated (`WHERE id > cursor ORDER BY id ASC LIMIT 500`) chunked transactions (with a clean fallback when lightweight unit-test mock DBs don't implement `.orderBy()`).

### 3.3 Split Monolithic `apps/api/src/routes/admin.ts` (~1,900+ LOC)
Split along domain boundaries matching the existing `admin-logs.ts` / `admin-email.ts` / `admin-operations.ts` / `admin-webhooks.ts` pattern:
- `apps/api/src/routes/admin-helpers.ts` (shared `createAdminRouteHelpers`, `getAuthUser`, `billingModeErrorResponse`, `omitAdminSecret`, `resultSuccess`, `resultError`, `publicMutationResult`, etc.)
- `apps/api/src/routes/admin-settings.ts` (`/session`, `/status`, `/verify-admin-secret`, `/dashboard/stats`, `/application-settings*`)
- `apps/api/src/routes/admin-users.ts` (`/users*`)
- `apps/api/src/routes/admin-billing.ts` (`/users/:userId/credits/*`, `/users/:userId/subscription`, `/billing/*`)
- `apps/api/src/routes/admin-discounts.ts` (`/discounts*`)
- `apps/api/src/routes/admin-vouchers.ts` (`/vouchers*`)
- `apps/api/src/routes/admin-notifications.ts` (`/notifications*`)
- **MultiTenant addition:** Also extract `/organizations*` admin endpoints (if present in MultiTenant's `admin.ts`) into `apps/api/src/routes/admin-organizations.ts`.
- Keep `apps/api/src/routes/admin.ts` as a thin (~45-line) composition root that applies feature gates and registers all `registerAdmin*Routes(...)` modules.
- Update `getSourceDefinedAppRoutes()` in `apps/api/tests/app.functional.test.ts` to include all new `admin-*.ts` files.

### 3.4 Deduplicate Next.js CSP, UI Primitives, Schemas & Shared Components
- **`packages/frontend-shared/src/proxy.ts`:** Add `createCspNonce()` and `buildContentSecurityPolicy({ nonce, apiUrl, isProduction, allowBlobImages })`.
- **`apps/web/src/proxy.ts` & `apps/admin/src/proxy.ts`:** Replace duplicated local `createNonce()` and `contentSecurityPolicy()` with the shared helpers from `@platform/frontend-shared/proxy`.
- **`packages/frontend-shared/src/cn.ts`, `src/ui/*`, `src/schemas/*`, `src/icons/*`, `src/hooks/use-hydrated.ts`, `src/components/{theme-toggle,toaster-provider}.tsx`:**
  - Move the 30 shared shadcn UI components (keeping app-specific `sidebar.tsx` local), 4 shared schemas (`auth`, `credits`, `notification`, `user`), `cn`, social icons, `useIsHydrated`, `ThemeToggle`, and `ToasterProvider` into `@platform/frontend-shared`.
  - Keep thin 1-line re-exports in `apps/web/src/components/ui/*`, `apps/admin/src/components/ui/*`, etc. so existing `@/...` imports work with zero churn and Tailwind v4 `@source "../../../../packages/frontend-shared/src"` automatically scans them.
  - Add the Radix/table/cva/clsx/tailwind-merge peerDependencies to `packages/frontend-shared/package.json` and run `bun install`.

### 3.5 Distributed Mobile Backoff, Auth Module Split, Bootstrap Split & Typed Capability Errors
- **Split `packages/auth-core/src/create-auth-module.ts`:**
  - Extract `packages/auth-core/src/auth-events.ts` (`redactAuthLogBody`, `parseAuthenticationPayload`, `createAuthenticationNotifier`) and `packages/auth-core/src/mobile-router.ts` (`createMobileAuthRouter`, `mobileSignInBackoffMs`, `gateInputForUser`).
  - Support injectable `mobileSignInBackoff?: MobileSignInBackoffStore` (keyed by `email:clientIp` when `resolveClientIp` returns an IP) and `onAuthError` (replacing raw `console.error` in production).
- **Postgres mobile backoff store (`apps/api/src/modules/security/postgres-mobile-backoff-store.ts`):**
  - Implement `createPostgresMobileSignInBackoffStore(db)` backed by `rate_limit_buckets` with SHA-256 hashed keys so backoff state survives restarts and is shared across API replicas. Add unit test `apps/api/tests/modules/security/postgres-mobile-backoff-store.test.ts`.
- **Split `apps/api/src/bootstrap.ts`:**
  - Extract `apps/api/src/modules/auth/refresh-token-store.ts` (`createMobileRefreshTokenStore`) and `apps/api/src/composition/auth.ts` (`createPlatformAuthModules`, `createPaymentProviderAuthPlugins`). Wire `mobileSignInBackoff` and `onAuthError: (e) => logger.warn(...)` there.
- **Typed domain errors for capability consumption:**
  - Create `apps/api/src/modules/billing/errors.ts` (`CapabilityDomainError` with `kind: "conflict" | "rejected"`), throw it from `capability-service.ts` and `billing/service.ts`, and handle `error instanceof CapabilityDomainError` first in `apps/api/src/routes/me.ts`.
- **Keep CI browser test fixtures off tmpfs `/tmp` (`scripts/run-postgres-tests.ts`):**
  - Create `saas-browser-fixture-*` under `process.env.RUNNER_TEMP?.trim() || tmpdir()` instead of `tmpdir()` directly, wrap the full fixture lifecycle in `try/finally`, and add `SIGINT`/`SIGTERM` cleanup handlers so self-hosted runners never hit `/tmp` tmpfs user quotas (`EDQUOT`).

---

## Reference File Manifest from `Boilerplate-SingleTenant-Hono`

The target session can inspect the exact reference implementations directly in `/Users/wim/Code/Repositories/Personal/Boilerplate-SingleTenant-Hono` for any file below:

- **New backend files:**
  - `apps/api/src/lib/utils.ts` (+ `apps/api/tests/lib/utils.test.ts`)
  - `apps/api/src/composition/auth.ts`
  - `apps/api/src/modules/auth/refresh-token-store.ts`
  - `apps/api/src/modules/billing/errors.ts`
  - `apps/api/src/modules/security/postgres-mobile-backoff-store.ts` (+ `apps/api/tests/modules/security/postgres-mobile-backoff-store.test.ts`)
  - `apps/api/src/routes/admin-helpers.ts`
  - `apps/api/src/routes/admin-settings.ts`
  - `apps/api/src/routes/admin-users.ts`
  - `apps/api/src/routes/admin-billing.ts`
  - `apps/api/src/routes/admin-discounts.ts`
  - `apps/api/src/routes/admin-vouchers.ts`
  - `apps/api/src/routes/admin-notifications.ts`
- **New `packages/auth-core` files:**
  - `packages/auth-core/src/auth-events.ts`
  - `packages/auth-core/src/mobile-router.ts`
- **New `packages/frontend-shared` files:**
  - `packages/frontend-shared/src/cn.ts`
  - `packages/frontend-shared/src/ui/*.tsx` (30 shared primitives: all `components/ui/*.tsx` except `sidebar.tsx`)
  - `packages/frontend-shared/src/schemas/{auth,credits,notification,user}.ts`
  - `packages/frontend-shared/src/icons/{github-icon,google-icon}.tsx`
  - `packages/frontend-shared/src/hooks/use-hydrated.ts`
  - `packages/frontend-shared/src/components/{theme-toggle,toaster-provider}.tsx`

---

## Verification Checklist (Run in `Boilerplate-MultiTenant-Hono`)

```sh
bun install
bun run db:check
bun run check:secrets
bun run audit:dependencies
bun run check:workflow-actions
bun run check:architecture
bun run billing:check
bun run typecheck:all
bun run lint:strict
bun run test:all
bun run --cwd apps/web build
bun run --cwd apps/admin build
```

*(When Docker / a local test Postgres is running, also run `bun run test:integration:postgres` and `bun run test:e2e:all`.)*
