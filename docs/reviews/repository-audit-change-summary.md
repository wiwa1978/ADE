# Repository audit change summary

This summary groups the current working-tree changes that were reviewed and kept as part of the audit/remediation pass.

## 1. Dependency and lockfile updates

### Root
- `package.json`
- `bun.lock`

### Applications
- `apps/api/package.json`
- `apps/web/package.json`
- `apps/admin/package.json`

### Packages
- `packages/auth-client/package.json`
- `packages/auth-core/package.json`
- `packages/contracts/package.json`
- `packages/email-core/package.json`
- `packages/frontend-shared/package.json`
- `packages/module-contracts/package.json`
- `packages/payments-core/package.json`
- `packages/platform-db/package.json`

#### Notes
- Updated safe patch/minor dependencies already present in the working tree.
- Removed unused frontend dependencies from `apps/web` and `apps/admin`:
  - `next-themes`
  - `leaflet`
  - `react-leaflet`
  - `maplibre-gl`
  - `@googlemaps/js-api-loader`
  - `@types/leaflet`

## 2. Quality gates and repository controls

- `scripts/check-secrets.ts`
- `tsconfig.test-scripts.json`
- `README.md`

#### Notes
- Added and typed a high-confidence secret scan.
- Wired the script into type-check coverage for test scripts.
- Documented local usage in the README.

## 3. API security/correctness hardening

- `apps/api/src/routes/me.ts`
- `apps/api/src/routes/admin.ts`
- `apps/api/src/routes/admin-operations.ts`
- `apps/api/tests/app.authz.functional.test.ts`
- `apps/api/tests/app.functional.test.ts`

#### Notes
- Sanitized user/admin-facing error responses so internal/provider details are logged server-side instead of returned to clients.
- Added regression tests for the sanitized responses.

## 4. Shared frontend typing fixes

- `packages/frontend-shared/src/auth-action-buttons.tsx`
- `packages/frontend-shared/src/settings/deps.ts`

#### Notes
- Reworked shared component contracts to avoid cross-package React `ref` type conflicts.
- This unblocked web/admin type-checking and production builds.

## 5. Web/admin hydration and effect cleanup

### Web
- `apps/web/src/components/layout/shared/language-selector.tsx`
- `apps/web/src/components/layout/shared/theme-toggle.tsx`
- `apps/web/src/components/providers/theme-provider.tsx`
- `apps/web/src/hooks/use-compact-navigation.ts`

### Admin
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

#### Notes
- Replaced mount-only `setState` effects with SSR-safe hydration hooks or `useSyncExternalStore` patterns.
- Removed render/effect patterns flagged by current React lint rules.

## 6. Next.js App Router layout fix

- `apps/admin/src/app/layout.tsx`
- `apps/admin/src/app/[locale]/layout.tsx`

#### Notes
- Restored the required root layout for the admin app.
- Moved root layout responsibilities out of the locale layout.

## 7. Test and coverage DX improvements

- `apps/api/package.json`
- `apps/api/vitest.config.ts`

#### Notes
- `apps/api test:integration` now fails fast with a clear message when `TEST_DATABASE_URL` is missing.
- Trimmed noisy V8 coverage remap warnings by excluding declaration-heavy external auth-core files while keeping executable auth-core coverage.

## Verification completed

Passed locally:
- `bun install --frozen-lockfile`
- `bun run check:secrets`
- `bun run audit:dependencies`
- `bun run check:workflow-actions`
- `bun run check:architecture`
- `bun run typecheck:all`
- `bun run lint:strict`
- `bun run test`
- `bun run test:ci`
- `bun run --cwd apps/web build`
- `bun run --cwd apps/admin build`
- `bun run --cwd apps/api test:coverage`

Blocked pending disposable PostgreSQL configuration:
- `bun run test:integration:postgres`
- `bun run test:e2e:admin:system`
