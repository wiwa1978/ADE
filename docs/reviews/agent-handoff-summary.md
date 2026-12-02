# Agent Handoff Summary

Use this summary to replicate the same hardening pass in another app/repo.

## Objective

Bring the target repo to a state where:
- typecheck passes
- lint passes
- tests pass
- production builds pass
- CI passes
- deploy workflow remains healthy
- DB-backed integration/system tests are runnable locally and in CI

---

## 1. Main categories of fixes

### A. Shared React type boundary fixes
**Problem:** shared frontend packages exposed component prop types too narrowly, causing cross-package React/ref incompatibilities in Next apps.

**Fix pattern:**
- Replace shared contracts that use `ComponentProps<"div">`, `ComponentProps<"button">`, `ComponentProps<"input">`
- Prefer explicit DOM prop types:
  - `HTMLAttributes<HTMLDivElement>`
  - `ButtonHTMLAttributes<HTMLButtonElement>`
  - `InputHTMLAttributes<HTMLInputElement>`

**Files changed in this repo:**
- `packages/frontend-shared/src/settings/deps.ts`
- `packages/frontend-shared/src/auth-action-buttons.tsx`

**Symptoms to look for in another repo:**
- `Type '...' is not assignable to type 'ComponentType<...>'`
- React `Ref` incompatibilities across package boundaries
- duplicate `@types/react`-style boundary issues

---

### B. Next.js App Router root layout fixes
**Problem:** admin app was missing a proper root layout, causing `next build` to fail.

**Fix pattern:**
- Add `src/app/layout.tsx`
- Keep `<html>` and `<body>` in the root layout only
- Move segment/locale layout responsibilities into nested layouts

**Files changed in this repo:**
- `apps/admin/src/app/layout.tsx`
- `apps/admin/src/app/[locale]/layout.tsx`

**Symptoms to look for in another repo:**
- `page.tsx doesn't have a root layout`
- nested layout incorrectly rendering `<html>` / `<body>`

---

### C. React hydration/effect cleanup
**Problems fixed:**
- `setState` directly in mount effects
- hydration guards implemented with `mounted` state + effect
- media-query state initialized through effect instead of stable store subscription
- derived state copied from props via effect

**Fix pattern:**
- Replace `mounted` boolean effects with shared hydration hook
- Replace viewport/media-query hooks with `useSyncExternalStore`
- Use lazy state initializers for impure date/time defaults
- Avoid sync `setState` in effects where possible

**Files changed in this repo:**
- `apps/web/src/components/layout/shared/language-selector.tsx`
- `apps/admin/src/components/layout/shared/language-selector.tsx`
- `apps/web/src/components/layout/shared/theme-toggle.tsx`
- `apps/admin/src/components/layout/shared/theme-toggle.tsx`
- `apps/web/src/components/providers/theme-provider.tsx`
- `apps/admin/src/components/providers/theme-provider.tsx`
- `apps/web/src/hooks/use-compact-navigation.ts`
- `apps/admin/src/hooks/use-mobile.ts`
- `apps/admin/src/components/layout/backend/admin/billing/discount-form.tsx`
- `apps/admin/src/components/layout/backend/admin/billing/discounts-section.tsx`
- `apps/admin/src/components/layout/backend/admin/billing/user-multi-select.tsx`
- `apps/admin/src/components/layout/backend/admin/logs/logs-viewer.tsx`
- `apps/admin/src/components/layout/backend/admin/system/runtime-settings-card.tsx`
- `apps/admin/src/components/layout/backend/billing/credit-balance.tsx`
- `apps/admin/src/components/layout/backend/shared/backend-topbar-notifications.tsx`

**Lint symptoms to look for:**
- `react-hooks/set-state-in-effect`
- `react-hooks/purity`
- `Cannot call impure function during render`

---

### D. API error sanitization
**Problem:** some routes exposed raw internal/provider/service errors to clients.

**Fix pattern:**
- Do not return raw `error.message` from internal services
- Log server-side details with stable event names
- Return safe generic client-facing messages
- Add regression tests proving internal messages are not leaked

**Files changed in this repo:**
- `apps/api/src/routes/me.ts`
- `apps/api/src/routes/admin.ts`
- `apps/api/src/routes/admin-operations.ts`
- `apps/api/tests/app.authz.functional.test.ts`
- `apps/api/tests/app.functional.test.ts`

**Good message examples:**
- `Failed to update transaction basket`
- `Failed to consume transaction entitlement`
- `Failed to generate discount code`

---

### E. Secret scanning / repo controls
**Problem:** repo needed a local+CI secret hygiene gate.

**Fix pattern:**
- Add a small script that walks `git ls-files`
- Reject tracked `.env` files except `.env.example`
- Scan only for a small number of high-confidence signatures
- Wire the script into CI/local verification and TS script typecheck

**Files changed in this repo:**
- `scripts/check-secrets.ts`
- `tsconfig.test-scripts.json`
- `README.md`

---

### F. Unused dependency removal
**Problem:** unnecessary frontend packages increased supply-chain and bundle surface.

**Fix pattern:**
- Search for real source usage before removing
- Remove only truly unused runtime/type packages

**Removed in this repo:**
- `next-themes`
- `leaflet`
- `react-leaflet`
- `maplibre-gl`
- `@googlemaps/js-api-loader`
- `@types/leaflet`

**Files changed in this repo:**
- `apps/web/package.json`
- `apps/admin/package.json`
- `bun.lock`

---

### G. Coverage tooling cleanup
**Problem:** V8 coverage emitted noisy remap/parse warnings for declaration-heavy external TS files.

**Fix pattern:**
- Keep executable modules included
- Exclude declaration/config-only files that add no useful coverage signal

**Files changed in this repo:**
- `apps/api/vitest.config.ts`

---

### H. DB-backed system test runner fixes
**Problems fixed:**
- local/system test runner was missing required env vars
- Azure PostgreSQL test DB required SSL

**Fix pattern:**
- Ensure temp workspace/system-runner injects all required app startup env vars
- Don’t rely on `.env` files existing inside test fixture workspaces
- For Azure Postgres, use `?sslmode=require`

**Files changed in this repo:**
- `scripts/run-postgres-tests.ts`

**Env added/ensured for system tests:**
- `BETTER_AUTH_SECRET`
- `JWT_SECRET`
- `JWT_ISSUER`
- `JWT_AUDIENCE`
- `AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING`
- `AZURE_PRIVACY_EXPORT_STORAGE_CONTAINER`

**Important connection string note:**
```bash
postgresql://USER:PASSWORD@HOST:5432/your-test-db?sslmode=require
```

---

### I. Workflow modernization
**Changes made:**
- upgraded `actions/setup-node`
- refreshed selected workflow action pins
- pinned runner image to `ubuntu-24.04`
- improved manual workflow `run-name`

**Files changed in this repo:**
- `.github/workflows/test.yml`
- `.github/workflows/deploy-production.yml`
- `.github/workflows/deploy-production-infra.yml`
- `.github/workflows/verify-production-operations.yml`

**Good workflow practices to reuse:**
- pin SHAs with version comments
- replace `ubuntu-latest` with `ubuntu-24.04` for runner stability
- add descriptive `run-name` to manual workflows

---

## 2. Files changed in this repo

### Root / repo controls
- `README.md`
- `package.json`
- `bun.lock`
- `tsconfig.test-scripts.json`
- `scripts/check-secrets.ts`
- `scripts/run-postgres-tests.ts`
- `docs/reviews/repository-audit-change-summary.md`

### GitHub Actions
- `.github/workflows/test.yml`
- `.github/workflows/deploy-production.yml`
- `.github/workflows/deploy-production-infra.yml`
- `.github/workflows/verify-production-operations.yml`

### API
- `apps/api/package.json`
- `apps/api/vitest.config.ts`
- `apps/api/src/routes/me.ts`
- `apps/api/src/routes/admin.ts`
- `apps/api/src/routes/admin-operations.ts`
- `apps/api/tests/app.authz.functional.test.ts`
- `apps/api/tests/app.functional.test.ts`

### Web
- `apps/web/package.json`
- `apps/web/src/components/layout/shared/language-selector.tsx`
- `apps/web/src/components/layout/shared/theme-toggle.tsx`
- `apps/web/src/components/providers/theme-provider.tsx`
- `apps/web/src/hooks/use-compact-navigation.ts`

### Admin
- `apps/admin/package.json`
- `apps/admin/src/app/layout.tsx`
- `apps/admin/src/app/[locale]/layout.tsx`
- `apps/admin/src/components/layout/shared/language-selector.tsx`
- `apps/admin/src/components/layout/shared/theme-toggle.tsx`
- `apps/admin/src/components/providers/theme-provider.tsx`
- `apps/admin/src/hooks/use-mobile.ts`
- `apps/admin/src/components/layout/backend/admin/billing/discount-form.tsx`
- `apps/admin/src/components/layout/backend/admin/billing/discounts-section.tsx`
- `apps/admin/src/components/layout/backend/admin/billing/user-multi-select.tsx`
- `apps/admin/src/components/layout/backend/admin/logs/logs-viewer.tsx`
- `apps/admin/src/components/layout/backend/admin/system/runtime-settings-card.tsx`
- `apps/admin/src/components/layout/backend/billing/credit-balance.tsx`
- `apps/admin/src/components/layout/backend/shared/backend-topbar-notifications.tsx`

### Shared packages
- `packages/auth-client/package.json`
- `packages/auth-core/package.json`
- `packages/contracts/package.json`
- `packages/email-core/package.json`
- `packages/frontend-shared/package.json`
- `packages/frontend-shared/src/auth-action-buttons.tsx`
- `packages/frontend-shared/src/settings/deps.ts`
- `packages/module-contracts/package.json`
- `packages/payments-core/package.json`
- `packages/platform-db/package.json`

---

## 3. Verification commands that mattered

### Baseline / local quality gates
```bash
bun install --frozen-lockfile
bun run typecheck:all
bun run lint:strict
bun run test
bun run test:ci
bun run --cwd apps/web build
bun run --cwd apps/admin build
```

### DB-backed validation
```bash
TEST_DATABASE_URL='postgresql://.../your-test-db?sslmode=require' bun run test:integration:postgres
TEST_DATABASE_URL='postgresql://.../your-test-db?sslmode=require' bun run test:e2e:admin:system
```

---

## 4. What another agent should inspect first

1. **Shared frontend package typing**
   - especially shared component contracts using `ComponentProps<...>`

2. **Next App Router layout correctness**
   - ensure there is a proper root `app/layout.tsx`

3. **Hydration/media-query mount effects**
   - look for `mounted` booleans and `setState` in `useEffect`

4. **API error leakage**
   - routes returning raw service/provider/internal error messages

5. **System test runner env completeness**
   - temp workspaces need all app startup env vars

6. **Azure Postgres SSL requirement**
   - use `?sslmode=require` when needed

7. **Workflow runner/action freshness**
   - stale pins
   - `ubuntu-latest` drift

---

## 5. Ultra-short checklist for another coding agent

- Fix shared React type boundaries in shared packages
- Ensure Next app has a proper root App Router layout
- Replace mount-only hydration/media `setState` effects with hydration hook / `useSyncExternalStore`
- Remove raw internal error leakage from API responses; log internally, return safe messages
- Add a `check-secrets` script and wire it into validation
- Remove unused dependencies after source usage verification
- Silence non-useful coverage remap noise without dropping meaningful coverage
- Complete env injection in DB-backed system test runner
- Use Azure Postgres test URLs with `sslmode=require`
- Refresh workflow action pins and pin runner image (`ubuntu-24.04`)

---

## Download / reuse

This file is intended to be copied directly into another repo or provided to another agent as implementation guidance.
