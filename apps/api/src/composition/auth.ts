import { isIP } from "node:net";

import { queueAfterTransactionHook } from "@better-auth/core/context";
import { passkey } from "@better-auth/passkey";
import { dodopayments, portal } from "@dodopayments/better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { admin, haveIBeenPwned, magicLink, openAPI, twoFactor } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";
import type DodoPayments from "dodopayments";
import { eq } from "drizzle-orm";

import { authAdditionalUserFields, createAuthModule, type AuthModuleOptions } from "@platform/auth-core";
import type { createEmailModule } from "@platform/email-core";
import type { PaymentWebhookIngestion } from "@platform/payments-core";
import { user, type PlatformDb } from "@platform/platform-db";

import { authConfig } from "../config/auth";
import { createAuthRealmConfig } from "../config/auth-realms";
import { buildSocialProviders } from "../config/auth-social-providers";
import { useSecureCookies } from "../config/cookies";
import { env } from "../env";
import { expandLocalDevOriginAliases } from "../lib/local-dev-origins";
import { resolveClientIdentity, type RateLimitStore } from "../middleware/request-guardrails";
import { createMobileRefreshTokenStore } from "../modules/auth/refresh-token-store";
import { AccountClosurePendingError, type createAccountClosureService } from "../modules/billing/account-closure";
import type { createEmailTemplateService } from "../modules/email/template-service";
import type { createOperationalEventsService } from "../modules/operations/operational-events";
import { createBetterAuthDodoWebhook } from "../modules/payments/better-auth-webhook-context";
import { createPostgresMobileSignInBackoffStore } from "../modules/security/postgres-mobile-backoff-store";
import { logger } from "../observability/logger";
import type { createProductLifecycleCoordinator } from "./product-lifecycle";

type BetterAuthOptions = NonNullable<AuthModuleOptions["betterAuthOptions"]>;
type BetterAuthRateLimitStorage = NonNullable<NonNullable<BetterAuthOptions["rateLimit"]>["customStorage"]>;

const containerIngressTrustedProxies = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "::1/128",
  "fc00::/7",
];

export function createPaymentProviderAuthPlugins(
  client: DodoPayments | null,
  dodoWebhookIngestion: PaymentWebhookIngestion,
) {
  if (!client) {
    return [];
  }

  const getCustomerParams = (authUser: { id: string }) => ({
    metadata: {
      userId: authUser.id,
    },
  });
  const webhookPlugins = env.DODO_PAYMENTS_WEBHOOK_SECRET
    ? [createBetterAuthDodoWebhook(env.DODO_PAYMENTS_WEBHOOK_SECRET, dodoWebhookIngestion)]
    : [];

  return [
    dodopayments({
      client,
      createCustomerOnSignUp: true,
      getCustomerParams,
      use: [portal(), ...webhookPlugins],
    }),
  ];
}

export function createPlatformAuthModules(deps: {
  db: PlatformDb;
  rateLimitStore: RateLimitStore;
  adminAllowlist: Set<string>;
  accountClosureService: ReturnType<typeof createAccountClosureService>;
  productLifecycle: ReturnType<typeof createProductLifecycleCoordinator>;
  emailModule: ReturnType<typeof createEmailModule>;
  emailTemplateService: ReturnType<typeof createEmailTemplateService>;
  operationalEventsService: ReturnType<typeof createOperationalEventsService>;
  dodoPaymentsClient: DodoPayments | null;
  dodoWebhookIngestion: PaymentWebhookIngestion;
}) {
  const {
    db,
    rateLimitStore,
    adminAllowlist,
    accountClosureService,
    productLifecycle,
    emailModule,
    emailTemplateService,
    operationalEventsService,
    dodoPaymentsClient,
    dodoWebhookIngestion,
  } = deps;

  const refreshTokens = createMobileRefreshTokenStore(db);
  const mobileSignInBackoff = createPostgresMobileSignInBackoffStore(db);

  const betterAuthRateLimitStorage: BetterAuthRateLimitStorage = {
    async consume(key, rule) {
      const result = await rateLimitStore.consume(`better-auth:${key}`, {
        windowMs: rule.window * 1000,
        max: rule.max,
      });

      return { allowed: result.allowed, retryAfter: result.allowed ? null : result.retryAfterSeconds };
    },
  };

  function createBetterAuthOptions(realmConfig: ReturnType<typeof createAuthRealmConfig>): BetterAuthOptions {
    return {
      secret: env.BETTER_AUTH_SECRET,
      baseURL: `${env.API_URL}${realmConfig.basePath}`,
      trustedOrigins: expandLocalDevOriginAliases(
        realmConfig.includePublicPlugins
          ? [
              env.APP_URL,
              env.API_URL,
              ...(env.ADMIN_APP_URL ? [env.ADMIN_APP_URL] : []),
              ...(env.BETTER_AUTH_ALLOWED_ORIGINS?.split(",").map((item) => item.trim()).filter(Boolean) ?? []),
            ]
          : [realmConfig.applicationUrl, env.API_URL],
      ),
      rateLimit: {
        enabled: true,
        customStorage: betterAuthRateLimitStorage,
      },
      database: drizzleAdapter(db, {
        provider: "pg",
      }),
      databaseHooks: {
        user: {
          delete: {
            before: async (targetUser) => {
              try {
                await accountClosureService.prepare(targetUser.id);
              } catch (error) {
                logger.error({ userId: targetUser.id, error }, "account.closure.pending");
                throw new APIError("CONFLICT", {
                  message: error instanceof AccountClosurePendingError
                    ? error.message
                    : "Account closure is waiting for billing confirmation. Please retry or contact support.",
                });
              }
              await productLifecycle.deleteUserData(targetUser.id);
            },
            after: async (targetUser) => accountClosureService.complete(targetUser.id),
          },
        },
      },
      advanced: {
        cookiePrefix: realmConfig.cookiePrefix,
        useSecureCookies: useSecureCookies(),
        ipAddress: {
          trustedProxies: containerIngressTrustedProxies,
        },
        database: {
          generateId: () => crypto.randomUUID(),
        },
        cookies: {
          session_token: {
            attributes: {
              httpOnly: true,
              secure: useSecureCookies(),
              sameSite: env.COOKIE_SAMESITE,
              domain: env.COOKIE_DOMAIN,
              path: "/",
            },
          },
        },
      },
      user: {
        changeEmail: {
          enabled: authConfig.allowChangeEmail,
        },
        deleteUser: {
          enabled: authConfig.allowDeleteUser,
        },
        additionalFields: authAdditionalUserFields,
      },
      emailAndPassword: {
        enabled: true,
        disableSignUp: !realmConfig.includePublicPlugins,
        autoSignIn: !authConfig.requireEmailVerification,
        minPasswordLength: authConfig.passwordValidation.minLength,
        maxPasswordLength: authConfig.passwordValidation.maxLength,
        requireEmailVerification: authConfig.requireEmailVerification,
        resetPasswordTokenExpiresIn: authConfig.passwordResetTokenExpiresInHours * 60 * 60,
        revokeSessionsOnPasswordReset: true,
        onPasswordReset: async ({ user: resetUser }) => {
          await refreshTokens.revokeAllForUser?.(resetUser.id);
        },
        sendResetPassword: async ({ user: targetUser, url }) => {
          await queueAfterTransactionHook(async () => {
            await emailModule.sendTemplate({
              to: targetUser.email,
              ...await emailTemplateService.render("reset-password", { name: targetUser.name, url }),
            });
          });
        },
      },
      emailVerification: {
        sendOnSignUp: authConfig.sendVerificationEmailOnSignup,
        autoSignInAfterVerification: authConfig.autoSignInAfterVerification,
        expiresIn: authConfig.verificationTokenExpiresInHours * 60 * 60,
        sendVerificationEmail: async ({ user: targetUser, url }) => {
          await queueAfterTransactionHook(async () => {
            await emailModule.sendTemplate({
              to: targetUser.email,
              ...await emailTemplateService.render("verify-email", { name: targetUser.name, url }),
            });
          });
        },
      },
      socialProviders: realmConfig.includePublicPlugins ? buildSocialProviders(env, authConfig) : {},
      account: {
        accountLinking: {
          enabled: authConfig.allowAccountLinking,
          allowDifferentEmails: authConfig.allowDifferentEmailsOnLink,
        },
      },
      session: {
        expiresIn: authConfig.sessionExpiresIn,
        updateAge: authConfig.sessionUpdateAge,
        freshAge: authConfig.sessionFreshAge,
        cookieCache: {
          enabled: true,
          maxAge: 60 * 5,
        },
      },
      plugins: [
        ...(authConfig.enableTwoFactor
          ? [
              twoFactor({
                issuer: authConfig.twoFactorIssuer,
                backupCodes: {
                  length: 10,
                  characters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
                },
              }),
            ]
          : []),
        ...(authConfig.enablePasskeys
          ? [
              passkey({
                rpName: authConfig.twoFactorIssuer,
                rpID: new URL(realmConfig.applicationUrl).hostname,
                origin: realmConfig.applicationUrl,
              }),
            ]
          : []),
        ...(authConfig.enableMagicLink
          ? [
              magicLink({
                expiresIn: authConfig.magicLinkTokenExpiresInMinutes * 60,
                sendMagicLink: async ({ email, url }) => {
                  await queueAfterTransactionHook(async () => {
                    await emailModule.sendTemplate({
                      to: email,
                      ...await emailTemplateService.render("magic-link", { url }),
                    });
                  });
                },
              }),
            ]
          : []),
        ...(authConfig.enableHaveIBeenPwned ? [haveIBeenPwned()] : []),
        admin({
          defaultRole: "user",
          adminRoles: ["admin"],
          impersonationSessionDuration: 60 * 60,
          roles: {
            user: userAc,
            admin: adminAc,
          },
        }),
        ...(realmConfig.includePublicPlugins
          ? [
              openAPI({ disableDefaultReference: true }),
              ...createPaymentProviderAuthPlugins(dodoPaymentsClient, dodoWebhookIngestion),
            ]
          : []),
      ],
    };
  }

  function createAuthModuleOptions(
    betterAuthOptions: BetterAuthOptions,
    realm: "user" | "admin",
  ): AuthModuleOptions {
    return {
      betterAuthOptions,
      resolveClientIp: (headers) => {
        const ip = resolveClientIdentity(headers, env.TRUST_PROXY, env.TRUSTED_PROXY_HOPS);
        return isIP(ip) ? ip : null;
      },
      users: {
        async findById(userId) {
          const [record] = await db
            .select({
              id: user.id,
              role: user.role,
              email: user.email,
              emailVerified: user.emailVerified,
              twoFactorEnabled: user.twoFactorEnabled,
              banned: user.banned,
              banExpires: user.banExpires,
            })
            .from(user)
            .where(eq(user.id, userId))
            .limit(1);

          return record ?? null;
        },
      },
      admin: {
        allowlist: adminAllowlist,
        totpRequired: env.ADMIN_PORTAL_TOTP_REQUIRED,
      },
      jwt: {
        secret: env.JWT_SECRET,
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        accessTokenTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
        refreshTokenTtlSeconds: env.JWT_REFRESH_TTL_SECONDS,
      },
      refreshTokens,
      mobileSignInBackoff,
      onAuthError: (event) => {
        logger.warn({ realm, ...event }, "auth.request.failed");
      },
      onAuthenticationEvent: async (event) => {
        await operationalEventsService.record({
          category: "authentication",
          action: "authentication.login",
          outcome: event.outcome,
          userId: event.userId,
          source: event.source,
          requestId: event.requestId,
          ip: event.ip,
          userAgent: event.userAgent,
          errorCode: event.errorCode,
          errorMessage: event.errorMessage,
          metadata: { realm, statusCode: event.statusCode },
        });
      },
    };
  }

  const authModule = createAuthModule(
    createAuthModuleOptions(createBetterAuthOptions(createAuthRealmConfig("public")), "user"),
  );
  const adminAuthModule = createAuthModule(
    createAuthModuleOptions(createBetterAuthOptions(createAuthRealmConfig("admin")), "admin"),
  );

  return { authModule, adminAuthModule };
}
