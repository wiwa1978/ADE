# Security and quality audit, 2026-10-30

Scope: whole monorepo at `main` (2e402a7). Better Auth **1.6.33** (read from `node_modules`). Method: static reading of the code (not the docs), `bun` gates, and small executable probes of Hono and Better Auth routing. No application code was changed. Three failing regression tests were added (Phase 7). No live database or payment provider was used.

Not covered in depth (time-boxed): every handler body of `routes/admin.ts` (1,925 lines), email template rendering/XSS, the Stripe provider, most of `modules/billing/*` beyond the lock and idempotency paths, Bicep RBAC details, and the web/admin component code. Items in those areas are listed as unchecked in section 7.

---

## 1. Executive summary

**Can an unauthorized person get in? No, not with the current configuration.** I found no way to reach another user's data, to become admin, or to bypass the admin gate without already holding valid credentials. The admin gate (`requireAdminAccess`), the `/auth/admin/*` block, the IDOR scoping, the money paths and the webhook verification all held up.

The weaknesses are about **what happens after an account is compromised, and about latent switches that are one config change from being exploitable**:

1. **SEC-01 (High): the whole mobile auth API is unreachable.** `/auth/mobile/token|refresh|revoke` are shadowed by Better Auth's `/auth` catch-all because of mount order. Tests hide it because they mount the routers on separate apps.
2. **SEC-02 (High): resetting a password does not log anyone out.** `revokeSessionsOnPasswordReset` is unset, and mobile refresh tokens are never revoked on reset either. A stolen session survives the victim's recovery.
3. **SEC-03 (High): admin TOTP is off in production by design.** `ADMIN_PORTAL_TOTP_REQUIRED` defaults to `false`, production validation allows it, and `billing-operations.md` says to keep it `false`. The "admin requires TOTP" property you described does not hold today.
4. **SEC-04 (High, latent): `bun run audit:dependencies` fails.** Better Auth 1.6.33 has a **critical** advisory (OAuth state usable as a magic link, GHSA-965c-763c-88jm) plus two high. None is exploitable now because `enableMagicLink` is `false` and the OAuth Proxy plugin is unused, but flipping the `enableMagicLink` flag in `config/auth.ts` makes it an unauthenticated account takeover. It also blocks production CI.
5. **SEC-05 (Medium): social and passkey sign-in skip the second factor,** and the admin realm has both open sign-up and the social providers.

Gates: typecheck, lint, architecture, secrets, billing config and all 1,509 unit tests pass. Only the dependency audit fails.

---

## 2. Route inventory

Global middleware on every route, in order: `requestId`, `requestLogger`, `corsMiddleware`, `originGuard`, `requestGuardrails`, `securityHeaders`. `originGuard` only acts on unsafe methods that carry a session cookie and no `Authorization: Bearer`. Default body limit for POST/PUT/PATCH is 64 KiB unless a rule says otherwise.

"Realm": public cookie = `better-auth.session_token`, admin cookie = `better-auth-admin.session_token`.

| Path | Method | Authentication | Authorization | Rate limit | Body limit |
|---|---|---|---|---|---|
| `/login`, `/:locale/login` | GET | none (redirect to `APP_URL`) | none | none | n/a |
| `/auth/sign-in/email` | POST | none | none | 20/min/IP + 10 per 15 min per email | 8 KiB |
| `/auth/*` (Better Auth: sign-up, social, verify-email, reset/forgot password, 2FA, passkey, change-email, delete-user, session, openapi) | GET/POST/OPTIONS | none or cookie (public realm) | Better Auth per endpoint | Better Auth built-in (Postgres store); no app rule | 64 KiB |
| `/auth/admin/*` | all | cookie (public) then admin check, then **always 404** | `requireAdminAccess` then `notFound` | none | 64 KiB |
| `/auth/dodopayments/webhooks` | POST | webhook signature (Standard Webhooks) | n/a | none | 256 KiB |
| `/auth/dodopayments/checkout`, `/checkout-session`, `/portal` | POST/GET | cookie (public) via Better Auth plugin | Better Auth | Better Auth built-in | 64 KiB |
| `/auth/mobile/token` | POST | none (credentials) | gate: verified, no 2FA, not banned | 20/min/IP + 10 per 15 min per email, plus in-memory backoff | 8 KiB. **Unreachable, SEC-01** |
| `/auth/mobile/refresh`, `/revoke` | POST | refresh token | gate re-checked on refresh | 60/min/IP | 4 KiB. **Unreachable, SEC-01** |
| `/admin-auth/*` (Better Auth, admin realm: sign-in, **sign-up**, social, 2FA, passkey, ...) | GET/POST/OPTIONS | none or cookie (admin) | Better Auth per endpoint | guardrail rule reused via `/admin-auth` to `/auth` mapping (own bucket); otherwise Better Auth built-in | 64 KiB |
| `/admin-auth/admin/*` | all | cookie (admin) then `requireAdminAccess`, `blockImpersonatedAdminMutations`, then **always 404** | admin role + allowlist + TOTP (if enabled) | none | 64 KiB |
| `/admin-auth/admin/stop-impersonating` | POST | cookie (admin) | `requireAuth` only (intended: target is not an admin) | none | 64 KiB |
| `/session/me` | GET | cookie (public) or mobile JWT | none | none | n/a |
| `/session/admin/me` | GET | cookie (public) + `requireAdminAccess` | admin | none | n/a |
| `/health` | GET | none | none | none | n/a |
| `/ready` | GET | none | none (returns module health `detail`, SEC-14) | none | n/a |
| `/countries` | GET | none | none | none | n/a |
| `/logs/client` | POST | none | none | 30/min/IP | 4 KiB |
| `/payments/webhooks/:provider` | POST | webhook signature (`webhook-id/timestamp/signature`, 300 s window) | n/a | none | 256 KiB |
| `/payments/checkout` | POST | cookie (public) or mobile JWT | any verified user | 30/min/IP | 8 KiB |
| `/billing/reconcile` | GET | shared secret `Authorization: Bearer BILLING_RECONCILIATION_SECRET` (constant-time) | secret | 5/min/IP | n/a |
| `/me/*` (session, application-config, profile-address, customer-portal, data-exports, credits, capabilities, vouchers, subscription, transaction-basket/orders/entitlements, notifications) | various | cookie (public), mobile JWT, or API key (GET only, scoped) | scoped to `authUser.id` in SQL | per-route rules for POSTs (5 to 30/min/IP) | 4 to 8 KiB where ruled |
| `/me/api-keys` | GET/POST/DELETE | cookie or mobile JWT (API keys are refused: no scope matches) | own keys | POST 10/min/IP | 4 KiB |
| `/api/v1/notes/*` (product module) | GET/POST | cookie / mobile JWT (`access: "user"`) | capability and entitlement gates | module guardrails | 64 KiB |
| `/admin/*` (everything below, all methods) | all | cookie (admin) | `requireAdminAccess` then `blockImpersonatedAdminMutations` | per-route (see `request-guardrails.ts`) | 64 KiB default |
| `/admin/status`, `/admin/session` | GET | cookie (admin) | admin | none | n/a |
| `/admin/verify-admin-secret` | POST | cookie (admin) | `ADMIN_SECRET` constant-time compare | 5/min/IP | 2 KiB |
| `/admin/users/*` (list, get, stats, set-role, ban, unban, impersonate, revoke-sessions, set-password, product-access) | GET/POST/PUT | cookie (admin) | admin + `ADMIN_SECRET` for mutations | ban 5/min, set-password 10, impersonate 10, product-access 10; **set-role, unban, revoke-sessions: none** | 4 KiB / 64 KiB |
| `/admin/billing/*`, `/admin/discounts/*`, `/admin/vouchers/*`, `/admin/notifications/*`, `/admin/application-settings/*`, `/admin/dashboard/stats` | all | cookie (admin) | admin | refunds 10/min, reconcile 5/min, send-all 5/min, send-users 10/min; others none | 2 to 64 KiB |
| `/admin/operations/*` (jobs, runs, redrive, cancel, events, email deliveries) | all | cookie (admin) | admin | run/redrive/cancel 10/min | 2 to 16 KiB |
| `/admin/webhooks/*`, `/admin/logs/*`, `/admin/emails/*` | GET/PUT/POST | cookie (admin) | admin; template test also needs `ADMIN_SECRET` and only mails the acting admin | none | 64 KiB |
| `/admin/me/*`, `/admin/payments/*` | mirrors of `/me`, `/payments` | cookie (admin) | admin (auth skipped on the mirror because `/admin/*` already ran it) | reuse `/me` rules via path mapping | as `/me` |
| `/openapi.json`, `/api/openapi.json`, `/docs`, `/api/docs` | GET | **production: public-realm cookie + admin access. Non-production: none** | admin (prod only) | none | n/a |

Flagged:
- **Protection depends on middleware order:** `/admin/*` guards and `/auth/admin/*` guards are plain `app.use` calls that must run before the later `app.route`. Product `access: "admin"` routes rely on the `/admin/*` guard registered earlier (`composition/modules.ts` forces them under `/admin/`, which is good). Mobile routes break on the same mechanism (SEC-01).
- **No auth by design:** `/health`, `/ready`, `/countries`, `/logs/client`, `/login`, webhooks (signature).
- **Docs routes are only protected when `NODE_ENV === "production"`** (SEC-08).

---

## 3. Findings

| ID | Severity | Confidence | Category | Location | Title |
|---|---|---|---|---|---|
| SEC-01 | High | Confirmed | Bug / availability | `apps/api/src/platform-app.ts:176,179` | Mobile auth routes shadowed by the `/auth` catch-all |
| SEC-02 | High | Confirmed | Session management | `apps/api/src/bootstrap.ts:491-506` | Password reset does not revoke sessions or mobile refresh tokens |
| SEC-03 | High | Confirmed (owner-accepted) | Authentication | `apps/api/src/env.ts:30-35`, `billing-operations.md:58` | Admin TOTP not enforced in production |
| SEC-04 | High (latent Critical) | Confirmed | Dependencies | `package.json` (better-auth 1.6.33) | Better Auth advisories, audit gate failing |
| SEC-05 | Medium | Likely | 2FA bypass | `bootstrap.ts:537-556`, Better Auth `plugins/two-factor/index.mjs:222` | Social and passkey sign-in issue a full session without 2FA |
| SEC-06 | Medium | Confirmed | Token handling | `bootstrap.ts:639-650`, `create-auth-module.ts:376-420` | Refresh-token reuse is not detected and the chain is not revoked |
| SEC-07 | Medium | Likely | Impersonation | `platform-app.ts:117-125,164` | Impersonated admin-realm session can use Better Auth self-service endpoints, unaudited |
| SEC-08 | Medium | Confirmed | Configuration | `env.ts:16` | `NODE_ENV` defaults to `development` (fails open) |
| SEC-09 | Medium | Confirmed | DoS | `create-auth-module.ts:78-106,237-290` | Mobile sign-in lockout is per-process memory and keyed by victim email |
| SEC-10 | Low | Confirmed | Exposure | `bootstrap.ts:491-506` | Open sign-up on the admin realm |
| SEC-11 | Low | Confirmed | Rate limiting | `request-guardrails.ts:96-128` | No rate limit on `ADMIN_SECRET`-gated set-role, unban, revoke-sessions, email test |
| SEC-12 | Low | Confirmed | Bug / supply chain | `middleware/security-headers.ts:7`, `routes/docs.ts:10-17` | `/docs` blocked by CSP; unpinned CDN script with no SRI on the API origin |
| SEC-13 | Low | Confirmed | Crypto hygiene | `token-service.ts:46`, `env.ts:58,60` | JWT algorithm not pinned; `JWT_SECRET` may equal `BETTER_AUTH_SECRET`; 16-char minimum outside production |
| SEC-14 | Low | Confirmed | Info leak | `routes/system.ts:23-27` | `/ready` returns module health error messages unauthenticated |
| SEC-15 | Low | Confirmed | API keys | `modules/api-keys/service.ts:51`, `routes/me.ts:240-253` | API keys never expire by default and are not capped per user |
| SEC-16 | Low | Likely | Rate limiting | `request-guardrails.ts:138` | With `TRUST_PROXY=false` all clients share one bucket |
| MNT-01 | Low | Confirmed | Drift | `auth-core/src/additional-fields.ts` vs `auth-shared/src/additional-fields.ts` | Two different `authAdditionalUserFields` |
| MNT-02 | Low | Confirmed | Drift / dead config | `auth-shared/src/config.ts:20` and `apps/api/src/config/auth.ts` | `adminPortalTotpRequired: true` and other `authConfig` flags are not what runs |
| MNT-03 | Info | Confirmed | Leftovers | `FOUNDATION.md`, `README.md`, `docs/foundation-backport.md`, `apps/api/src/inngest/README.md`, test env stubs | WattsInsight / Intervals / OpenRouteService references and an empty `inngest` folder |

### SEC-01 Mobile auth routes are shadowed (High, Confirmed)

- **Scenario:** a mobile client calls `POST /auth/mobile/token` with valid credentials.
- **Evidence:** `platform-app.ts:176` registers `app.route("/auth", services.authModule.router)` and line 179 registers `app.route("/auth/mobile", ...)` afterwards. The auth router is `router.on(["GET","POST","OPTIONS"], "/*", ...)` (`create-auth-module.ts:227`) and always returns Better Auth's response. Hono answers with the first handler that returns, so the mobile router never runs. I reproduced the same registration order in a 10-line Hono script: it returns `404` from the catch-all.
- **Why tests miss it:** `tests/auth-core/mobile-token.route.test.ts:77-81` mounts `/auth/mobile` and `/auth` on two separate `Hono` instances, and `tests/app.functional.test.ts:391-455` mocks `authModule.router` without a catch-all.
- **Impact:** the documented mobile token/refresh/revoke API cannot be used. It fails closed (no token can be minted), so this is a functional break, not an exposure. It also means the mobile-specific hardening (gate, backoff, rotation) is untested in the real wiring.
- **Fix:** move `app.route("/auth/mobile", services.authModule.mobileRouter)` above `app.route("/auth", ...)`. Also add `mobile` and `session` routes to a real-router functional test.
- **Guard test:** `tests/security/audit-2026-10-30-regressions.test.ts` (SEC-01), plus a test that mounts the real `createAuthModule` routers in one app in platform order.

### SEC-02 Password reset does not revoke sessions (High, Confirmed)

- **Scenario:** an attacker holds a stolen session cookie (or a mobile refresh token). The victim notices, uses "forgot password", and resets it. The attacker's session stays valid for up to 7 days (`sessionExpiresIn`) and the refresh token for 30 days.
- **Evidence:** `bootstrap.ts:491-506` sets `resetPasswordTokenExpiresIn` and `sendResetPassword` but not `revokeSessionsOnPasswordReset`. Better Auth only deletes sessions when it is set (`node_modules/better-auth/dist/api/routes/password.mjs:172`). `change-password` revokes other sessions only if the client sends `revokeOtherSessions: true` (`update-user.mjs:180`). Nothing in the repo revokes `mobile_refresh_token` rows on password change (`grep mobileRefreshToken` shows only the auth-core callbacks).
- **Impact:** recovery does not evict an attacker. Also applies to ban-less compromise scenarios and to 2FA enablement.
- **Fix:** set `emailAndPassword.revokeSessionsOnPasswordReset: true` in `createBetterAuthOptions`; add an `onPasswordReset` hook that calls `refreshTokens.revokeAllForUser(userId)` (new method on the store); consider forcing `revokeOtherSessions` server-side on change-password.
- **Guard test:** SEC-02 in the regression file (config assertion); add an integration test that resets a password and checks `session` and `mobile_refresh_token` rows.

### SEC-03 Admin TOTP not enforced in production (High, Confirmed, owner-accepted)

- **Evidence:** `env.ts:30-35` defaults `ADMIN_PORTAL_TOTP_REQUIRED` to `false`; the production block (`env.ts:86-155`) does not require it; `billing-operations.md:58` says "Keep `ADMIN_PORTAL_TOTP_REQUIRED=false` while testing"; `tests/config/admin-totp-env.test.ts` asserts that default. `require-admin-access.ts:55` only checks TOTP when the flag is true. `authConfig.adminPortalTotpRequired: true` in `packages/auth-shared/src/config.ts:20` is unused (MNT-02).
- **Impact:** an admin account (role admin + allowlisted) is protected by a password alone. With `ADMIN_SECRET` still needed for destructive actions, the damage is limited to read access, admin-secret-free mutations (refunds, discounts, vouchers, notifications, jobs) and anything an attacker can do once they also learn the secret.
- **Fix:** require `ADMIN_PORTAL_TOTP_REQUIRED=true` in the production block of `env.ts` (or invert the default), and update the config test and billing-operations.md. Do this before the first real customer.
- **Guard test:** SEC-03 in the regression file. It contradicts the existing "defaults to false" test only for `NODE_ENV=production`.

### SEC-04 Better Auth advisories (High, latent Critical, Confirmed)

`bun run audit:dependencies` output: GHSA-965c-763c-88jm (critical), GHSA-r4xp-prcw-77qf (high), GHSA-q84f-53jg-9ppm (high), GHSA-44jh-23m7-hpcf (low, x3), all fixed in 1.7.7. `.github/dependency-advisories.json` has no allowances, so the gate fails. Per the advisory text:
- *Critical (OAuth state as magic link):* needs the magic-link plugin. `authConfig.enableMagicLink` is `false`, so the plugin is not loaded (`bootstrap.ts:557`). **Not exploitable now.** Setting that flag to `true` while Google/GitHub are configured and the default DB state storage is in use would allow signing in as any user whose email is known.
- *High (OAuth Proxy):* plugin not used. Not exploitable.
- *High (device login approval):* device authorization plugin not used. Not exploitable.
- *Low (concurrent requests exceed rate limits on Postgres):* **applies.** The Better Auth limiter uses `rateLimitStore.consume`, an atomic upsert, so the exposure is probably smaller than the advisory implies, but the app-level limits are the stronger control either way. Unverified.
- **Fix:** upgrade `better-auth`, `@better-auth/passkey`, the adapters and `@dodopayments/better-auth` together to ≥1.7.7 once published, re-run the gate. Until then keep `enableMagicLink: false` and add a comment at the flag. If a 1.7.x release is not available, add time-boxed allowances with owner and reason in `.github/dependency-advisories.json`.
- The forced overrides in the root `package.json` (`@azure/msal-node` 7.1.1 and the others) were not re-validated: `bun audit` did not flag any of them.

### SEC-05 2FA is skipped by social and passkey sign-in (Medium, Likely)

- **Evidence:** Better Auth's two-factor `after` hook matches only `/sign-in/email`, `/sign-in/username`, `/sign-in/phone-number` (`plugins/two-factor/index.mjs:222`). Social callbacks and passkey authentication create a session directly. `buildSocialProviders` is applied to **both** realms (`bootstrap.ts:520`), and passkey is enabled in both (`bootstrap.ts:548`). `requireAdminAccess` checks the `twoFactorEnabled` flag of the user, not whether this session performed a second factor.
- **Scenario:** an admin has TOTP enabled and a Google account (verified email equals the account email) linked, or any admin whose Google/GitHub identity is compromised. Signing in via `/admin-auth/sign-in/social` yields a full admin-realm session with no TOTP prompt. Social login requires the provider redirect URI for `/admin-auth/callback/*` to be registered, so this is **Likely**, not Confirmed.
- **Fix:** do not configure social providers for the admin realm (`includePublicPlugins` is already the existing switch); keep passkey, which is itself strong, or require a session-level `twoFactorVerified` marker for admin access.
- **Test:** an integration test with a stub provider asserting that admin-realm social sign-in is not mounted.

### SEC-06 Refresh-token reuse is not detected (Medium, Confirmed)

- **Evidence:** `findActiveByHash` filters out revoked tokens (`bootstrap.ts:643-647`), so replaying an already-rotated token returns the generic "Invalid refresh token" (`create-auth-module.ts:380`) and nothing else happens. The "reused" error only fires on a concurrent race inside `rotate`. `replacedByTokenHash` is written but never read, so the chain is never revoked.
- **Impact:** a thief who replays a stolen, already-rotated token is not detected, and the legitimate user's newer token keeps working alongside the thief's.
- **Fix:** look up the token regardless of `revokedAt`; if it is revoked and has `replacedByTokenHash`, revoke every token for that user (or the family) and return `refreshTokenReused`.
- Rotation, hashing (SHA-256 of 256-bit random), expiry and ban/2FA/verification re-checks on refresh are correct. Blocked by SEC-01 for now.

### SEC-07 Impersonated sessions reach self-service endpoints (Medium, Likely)

- **Evidence:** `blockImpersonatedAdminMutations` is applied to `/admin/*` and `/admin-auth/admin/*` only (`platform-app.ts:117-125,162-164`). An impersonation session lives in the admin realm and belongs to a non-admin target user, so it can also call `/admin-auth/delete-user`, `/admin-auth/change-email`, `/admin-auth/update-user`, `/admin-auth/two-factor/*`, `/admin-auth/passkey/*` (Better Auth endpoints, not blocked). `delete-user` accepts a fresh session without a password. `requireAdminAccess` itself resolves the real actor for impersonated sessions (`require-admin-access.ts:33`), which is why reads under `/admin/*` keep working.
- **Impact:** an admin can perform destructive account actions as the target user with no audit entry, and without the `ADMIN_SECRET`, reason or last-admin checks that the audited routes enforce. The start of impersonation is audited, the actions are not. Duration is Better Auth's default (1 hour); `impersonationSessionDuration` is not set explicitly.
- **Fix:** add a middleware on `/admin-auth/*` that rejects unsafe methods for impersonated sessions except `/admin-auth/admin/stop-impersonating`, `/admin-auth/sign-out` and `get-session`; set `impersonationSessionDuration` explicitly.
- **Test:** unit test with the functional harness: `x-test-impersonated-by` plus `POST /admin-auth/delete-user` must be 403.

### SEC-08 `NODE_ENV` defaults to development (Medium, Confirmed)

`env.ts:16` falls back to `development`. In that mode: cookies are not `Secure` (`bootstrap.ts:474`), CORS accepts any `localhost`/`127.0.0.1`/same-hostname origin with credentials (`cors.ts:39-51`), `/docs` and the OpenAPI spec are public (`docs.ts:69`), the production secret/URL/storage validation is skipped (`env.ts:86`), and `developmentBillingBypass` can apply. The Dockerfile sets `ENV NODE_ENV=production`, which mitigates the container, but any other launch path (a worker started by hand, a platform that overrides env) fails open. **Fix:** make `NODE_ENV` required, or default to `production`.

### SEC-09 Mobile lockout (Medium, Confirmed)

The backoff (`create-auth-module.ts:78-106`) is an in-process `Map` keyed by the submitted email. Effects: (a) not shared across API replicas or restarts; (b) anyone can lock a victim out of mobile sign-in for up to 15 minutes by sending 5 wrong passwords, because the key is the victim's email and the check runs before the password is verified. It also happens before the persisted account lookup, so it does not leak existence. Limit already exists in Postgres (10 per 15 min per email, same victim-lockout property, but standard). **Fix:** drop the Map or move it to the Postgres store keyed by `email+IP`.

### Low findings (SEC-10 to SEC-16)

- **SEC-10:** `/admin-auth/sign-up/email` and admin-realm social sign-in create rows in the shared `user` table with role `user` (`role` has `input: false`). They cannot reach the admin portal. Effects: email-bombing via verification mails (only Better Auth's limiter), database clutter. Set `disableSignUp: true` and `socialProviders: {}` for the admin realm.
- **SEC-11:** `set-role`, `unban`, `revoke-sessions` and the template test have no guardrail rule; they do require `ADMIN_SECRET` (≥32 chars in production, constant-time compare), so brute force is infeasible, but add 10/min rules for consistency. Note the secret travels in the JSON body.
- **SEC-12:** `buildCsp` special-cases `/api/swagger` and `/api/docs` only (`security-headers.ts:7`). `/docs` (Scalar) gets `default-src 'none'`, so the page cannot load its script. The scripts come from `cdn.jsdelivr.net/npm/@scalar/api-reference` (unpinned) and `unpkg.com/swagger-ui-dist@5` (floating major) with no SRI, served from the API origin where an admin session exists.
- **SEC-13:** `jwtVerify` is called without `algorithms` (`token-service.ts:46`); with a byte-string secret only HS256/384/512 can pass, so this is hygiene. `JWT_SECRET` and `BETTER_AUTH_SECRET` are validated separately but may be equal; the minimum is 16 characters outside production.
- **SEC-14:** `/ready` returns each module's `detail` (raw `error.message` on exception) to anyone (`system.ts:23-27`). Return only `status` publicly.
- **SEC-15:** `expiresAt` is optional, there is no per-user key cap (list shows 50). Keys are 256-bit, SHA-256 hashed, scoped read-only, ban-checked. Consider a default 1-year expiry and a cap.
- **SEC-16:** with `TRUST_PROXY=false` (default) every client resolves to `"direct-client"`, so per-IP buckets become global and 20 sign-in attempts per minute from anyone lock everyone out. Production deploy sets `TRUST_PROXY=true` (`deploy-production-infra.yml:585`, verified by `verify-azure-operations.ts:62`), so this only affects other deployments. Fail startup in production if `TRUST_PROXY` is not explicitly set.

### Maintainability findings

- **MNT-01:** `bootstrap.ts` imports `authAdditionalUserFields` from `@platform/auth-core`, which has no `dateFormat`/`timeFormat`; `@platform/auth-shared` (used by the client) has them. If preferences are saved through Better Auth's `update-user`, the server strips them. Unverified; `tests/integration/date-time-preferences.integration.test.ts` should be checked against this.
- **MNT-02:** `authConfig` in `apps/api/src/config/auth.ts` and `packages/auth-shared/src/config.ts` carries flags (`adminPortalTotpRequired`, `allowBackupCodeRegeneration`, `rememberMeEnabled`, `enableHaveIBeenPwned`, `enablePasskeys`) of which only some are read; the 2FA flag has no effect. Treat the config as the contract or delete the unused flags.
- **MNT-03:** WattsInsight references remain in `FOUNDATION.md`, `README.md`, `docs/foundation-backport.md`, `apps/admin/tests/messages-copy.test.ts`, `apps/api/tests/deployment/boilerplate-backport.test.ts`, and the production-env tests stub `INTERVALS_*`, `WATTSINSIGHT_TOKEN_ENCRYPTION_KEY`, `OPENROUTESERVICE_API_KEY`. `apps/api/src/inngest/` contains only a README.

---

## 4. Gate results

| Command | Result |
|---|---|
| `bun run typecheck` | pass |
| `bun run lint:strict` | pass (web, admin; 0 warnings) |
| `bun run check:architecture` | pass ("Architecture boundaries valid") |
| `bun run check:secrets` | pass (1,037 tracked files) |
| `bun run billing:check` | pass |
| `bun run test` | pass: api 981, web 246, admin 153, packages 129 |
| `bun run audit:dependencies` | **FAIL** (verbatim): `Unapproved dependency advisories: GHSA-44jh-23m7-hpcf (@better-auth/drizzle-adapter), GHSA-44jh-23m7-hpcf (@better-auth/kysely-adapter), GHSA-q84f-53jg-9ppm (better-auth), GHSA-44jh-23m7-hpcf (better-auth), GHSA-r4xp-prcw-77qf (better-auth), GHSA-965c-763c-88jm (better-auth)` then `error: script "audit:dependencies" exited with code 1` |
| `bun run test:integration:postgres` | **not run**: no disposable `test` database was available |
| New file `tests/security/audit-2026-10-30-regressions.test.ts` | 3 tests, all fail as intended |

Note: `test:ci` includes `audit:dependencies`, so it currently fails.

---

## 5. Maintainability refactoring plan

Ordered by value and risk. Each step is one PR.

1. **Fix mount order and add a real-router functional test** (SEC-01). Smallest change, highest value.
2. **Extract `platform-app.ts` route registration into named steps** (`mountAuth`, `mountAdmin`, `mountMe`, `mountProductRoutes`) and add one test that asserts the final route table and the guard chain for each prefix. This removes the order dependency flagged in section 2.
3. **Split `routes/admin.ts` (1,925 lines)** along its existing seams: `admin-users.ts` (lines ~614-860: list, set-role, ban, impersonate, password, product-access), `admin-billing.ts` (~861-1436: stats, refunds, reconciliation), `admin-discounts.ts` (~1437-1660), `admin-vouchers.ts` (~1661-1808), `admin-notifications.ts` (~1809-end), `admin-settings.ts` (application settings, dashboard, session/status). The helpers (`withJsonBody`, `withQuery`, `withParams`, `recordAdminAuthAudit`, `registerAdminAuth*Action`) move to `routes/admin-helpers.ts`. `admin-operations.ts`, `admin-email.ts`, `admin-logs.ts`, `admin-webhooks.ts` already follow this pattern.
4. **Split `bootstrap.ts` (772 lines).** `createBetterAuthOptions` and `createAuthModuleOptions` (lines 395-710) become `composition/auth.ts` and take `db`, `services` as arguments; the refresh-token store becomes `modules/auth/refresh-token-store.ts` (also where SEC-06's reuse detection lands). `createPlatformServices` is then pure wiring. This also removes the module-level singletons that make `bootstrap` hard to test (`adminAllowlist`, the two `createAuthModule` calls).
5. **Split `create-auth-module.ts` (528 lines):** `mobile-router.ts` (token, refresh, revoke, backoff), `session-router.ts`, `require-auth.ts` factory, `auth-events.ts` (`notifyAuthentication`, redaction helpers).
6. **Make `request-guardrails.ts` rule lists derive from route declarations.** The `jsonBodyRoutes` list and `routeGuardrails` list are separate regex tables (and `guardrailPath` remaps prefixes). A renamed route silently loses its limit. Add a test that every mutating platform route has either a rule or an explicit "none" entry. Remove dead entries (`/auth/admin/stop-impersonating` is unreachable).
7. **Unify `authAdditionalUserFields`** into `auth-shared` and import it from both sides (MNT-01).
8. **Move all `process.env` reads behind `env.ts`.** `apps/web/src/proxy.ts` and `apps/admin/src/proxy.ts` read `process.env` directly (acceptable for Next.js edge), but `routes`, `middleware` import `env` at module load; the CORS and origin-guard modules compute sets at import time, which makes per-test configuration require `vi.resetModules()`.
9. **Frontend duplication:** the two `proxy.ts` files share CSP construction; move `contentSecurityPolicy` and `createNonce` into `frontend-shared/proxy`.
10. **Remove WattsInsight leftovers and the empty `inngest` folder** (MNT-03).

`check:architecture` enforces import-boundary rules from `scripts/architecture-rules.ts` and passes; I did not audit the rule set line by line against FOUNDATION.md. No `as any` or `as unknown as` occurs in `apps/api/src` or `packages/*/src`.

---

## 6. Test coverage of security-critical paths

Covered by existing tests: mobile gate (unit), request guardrails, origin guard, security headers, error handler, admin TOTP policy, impersonation block (functional with a pass-through auth mock), webhook flows, credit concurrency, checkout idempotency.

Not covered: real Better Auth wiring (everything under `/auth/*` is mocked in `app.functional.test.ts`), route order across `/auth` and `/auth/mobile`, social/passkey 2FA behavior, password-reset session revocation, refresh-token reuse, impersonated-session access to Better Auth endpoints, admin-realm sign-up, `/docs` under the production CSP, `/ready` output shape.

---

## 7. Checked and found safe

- **Role and privilege fields:** `role` has `input: false` (`auth-core/src/additional-fields.ts:3`); Better Auth's admin plugin marks `banned`, `banReason`, `banExpires` as non-input; `emailVerified` and `twoFactorEnabled` are not user-settable through `update-user`. Role changes go through `adminAuthApi.setRole` with a reason, self-change block, last-admin check and session revocation.
- **`/auth/admin/*` and `/admin-auth/admin/*` blocks:** executed against real Hono and Better Auth: trailing slash, double slash, `%61dmin`, `./`, `../` all return the app's 404 (Hono decodes before matching); `Admin` (case), `admin%2F...`, `;` variants and `/auth//admin` fall through to Better Auth, which returns 404 for them. Middleware is registered before the router. HEAD/OPTIONS are covered by `app.use`.
- **Admin gate:** allowlist is lowercased and trimmed on both sides; empty `ADMIN_ALLOWLIST` denies everyone; an impersonated session is authorized by the real actor; the allowlist is read from the DB-persisted email on every request. Changing email requires a verification link sent to the **new** address (`update-user.mjs:489-505`), so an allowlisted address cannot be claimed without the mailbox. Account linking requires the local email to be verified (`requireLocalEmailVerified` defaults to true, `oauth2/link-account.mjs:21`), which blocks pre-hijack by an unverified pre-registered account.
- **TOTP enrollment:** `enable` does not set `twoFactorEnabled` until the first valid TOTP is verified (`skipVerificationOnEnable` is unset), so a started enrollment does not count.
- **`ADMIN_SECRET`:** `timingSafeEqual` after a length check, 32-char minimum in production, unset or empty fails closed (`modules/admin/service.ts:68-87`); `/admin/verify-admin-secret` limited to 5/min.
- **Cookie sessions:** `requireAuth` calls `getSession` with `disableCookieCache: true` and re-reads the user, so ban/demotion/deletion take effect immediately for cookies, mobile JWT (DB lookup on each request) and API keys (ban check in SQL). The 5-minute cookie cache is not used for authorization.
- **Mobile JWT:** HS256 signing, issuer and audience verified, `type: "access"` claim required, 15-minute default TTL, 256-bit random refresh tokens stored as SHA-256, rotation in a transaction, revoke endpoint, gate re-run on refresh (blocked by SEC-01 but correct).
- **API keys:** 256-bit random, SHA-256 at rest, expiry and revocation filters in SQL, read-only scopes, exact-route allowlist, no access to admin, billing mutations or `/me/api-keys`.
- **CSRF and CORS:** `originGuard` rejects unsafe cookie-bearing requests with a missing, `null` or foreign Origin; admin paths accept only the admin origin; Bearer requests skip it (a cross-site page cannot add that header without a CORS preflight, which is refused). Cookie prefixes are separate per realm. `trustedOrigins` for the admin realm is limited to the admin app and API.
- **IDOR:** `/me/*` handlers use `authUser.id` taken from the session, and the services filter by `userId` in SQL (data exports: `eq(userId)` plus single-use token hash plus expiry; API keys: `eq(userId)` on revoke). No Azure SAS URLs are issued; downloads stream through the API and delete the blob after use.
- **Payments:** Standard Webhooks verification on the raw body, 300 s timestamp window, signed `webhook-id` used as the idempotency key (`claim`), failures recorded with safe metadata only, secret-missing returns 500 without detail. `/billing/reconcile` takes the secret from the `Authorization` header (not the URL), constant-time compare.
- **Money and credits:** `consumeCredits`, metered operations, capability entitlement consumption and checkout claim all take `select ... from "user" ... for update`, use idempotency keys with a fingerprint or feature check, and run in one transaction.
- **Registry:** module routes must declare `access`; `admin` routes must mount under `/admin/` (inherit the admin guards); `service` routes must bring their own middleware; reserved paths are rejected.
- **Secrets and logging:** production requires 32+ character `BETTER_AUTH_SECRET`, `JWT_SECRET`, `ADMIN_SECRET`, `BILLING_RECONCILIATION_SECRET`, HTTPS URLs, storage identity; redaction covers cookies, tokens, API keys, authorization, signatures, bearer strings and JWT-shaped strings; error responses are generic and stacks are logged only in development; `/logs/client` is size-limited, schema-validated and redacted.
- **CI and container:** all GitHub Actions are pinned to full commit SHAs; migrations use a separate `POSTGRES_MIGRATION_PASSWORD`; the API image is digest-pinned, runs as `node`, and sets `NODE_ENV=production`.
- **Unchecked** (see scope note): email template rendering, Stripe provider, the bodies of most `routes/admin.ts` handlers beyond users/governance, the DB role grants behind the migration/runtime separation, Bicep role assignments, and web/admin component code. `dangerouslySetInnerHTML` does not appear anywhere in `apps/` or `packages/`.

---

## 8. Remediation status (High findings)

- **SEC-01 fixed:** `/auth/mobile` is mounted before the `/auth` catch-all in `platform-app.ts`.
- **SEC-02 fixed:** `revokeSessionsOnPasswordReset: true` plus an `onPasswordReset` hook that revokes the user's mobile refresh tokens (`bootstrap.ts`). Not covered by a Postgres integration test (none was run).
- **SEC-03 fixed:** production `env.ts` rejects `ADMIN_PORTAL_TOTP_REQUIRED` unless `true`; `verify-azure-operations.ts`, `billing-operations.md` and `admin-totp-env.test.ts` updated. Deploy workflows already default the variable to `true`; any repository variable set to `false` must be removed before the next deploy.
- **SEC-04 fixed:** `better-auth`, `@better-auth/passkey`, `@better-auth/core` moved to `~1.7.14`; `audit:dependencies` passes. Adaptations for the 1.7 API: rate-limit storage is `consume`-only, `unlinkAccount` takes the account row id, `twoFactor.enable` result is narrowed to TOTP.
- Gates after the change: typecheck, lint:strict, architecture, secrets, workflow pins, billing, db:check, audit and all unit tests (984 api, 246 web, 153 admin, 129 packages) pass. Postgres integration tests and a manual sign-in/2FA/unlink smoke test were not run.
