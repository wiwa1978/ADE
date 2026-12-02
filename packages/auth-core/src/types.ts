import { betterAuth, type BetterAuthOptions } from "better-auth";
import type { MiddlewareHandler } from "hono";

import type { AuthRole } from "@platform/auth-shared";
import type { ErrorCode } from "@platform/contracts/wire";

export type AuthGuardContext = {
  auth: {
    api: {
      getSession: (args: { headers: Headers }) => Promise<unknown>;
    };
  };
};

export type AuthUserRecord = {
  id: string;
  role?: string | null;
  email?: string | null;
  /**
   * Required for the mobile sign-in gate. Cookie-only deployments may stub
   * these to `true`/`false`/`false` respectively, but mobile flows MUST
   * surface the real values so {@link enforceMobileSignInGate} can apply
   * email-verification, 2FA, and ban checks.
   */
  emailVerified?: boolean;
  twoFactorEnabled?: boolean | null;
  banned?: boolean | null;
  banExpires?: Date | null;
};

export type AuthenticationEvent = {
  outcome: "success" | "failure";
  source: "web" | "mobile";
  userId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  statusCode: number;
  errorCode?: string | null;
  errorMessage?: string | null;
};

export type MobileSignInBackoffStore = {
  retryAfterSeconds: (key: string, now: number) => Promise<number>;
  recordFailure: (key: string, now: number) => Promise<void>;
  clearFailures: (key: string) => Promise<void>;
};

export type AuthModuleOptions = {
  betterAuthOptions: BetterAuthOptions;
  auth?: ReturnType<typeof betterAuth>;
  users: {
    findById: (userId: string) => Promise<AuthUserRecord | null>;
  };
  admin: {
    allowlist: Set<string>;
    totpRequired: boolean;
  };
  jwt: {
    secret: string;
    issuer: string;
    audience: string;
    accessTokenTtlSeconds: number;
    refreshTokenTtlSeconds: number;
  };
  refreshTokens: {
    create: (args: { tokenHash: string; userId: string; expiresAt: Date }) => Promise<void>;
    findActiveByHash: (tokenHash: string) => Promise<{ userId: string } | null>;
    findByHash?: (tokenHash: string) => Promise<{
      userId: string;
      expiresAt: Date;
      revokedAt: Date | null;
      replacedByTokenHash: string | null;
    } | null>;
    rotate: (args: {
      currentTokenHash: string;
      nextTokenHash: string;
      userId: string;
      nextExpiresAt: Date;
    }) => Promise<boolean>;
    revokeByHash: (tokenHash: string) => Promise<void>;
    revokeAllForUser?: (userId: string) => Promise<void>;
    cleanupExpired: () => Promise<void>;
  };
  /** Distributed backoff store for failed mobile sign-ins (e.g. Postgres). Falls back to an in-memory store for isolated unit tests. */
  mobileSignInBackoff?: MobileSignInBackoffStore;
  onAuthenticationEvent?: (event: AuthenticationEvent) => Promise<void>;
  /** The host owns its trusted ingress configuration. Untrusted headers are never audit evidence. */
  resolveClientIp?: (headers: Headers) => string | null;
  /** Optional structured logger for auth failures; falls back to console.error when omitted. */
  onAuthError?: (event: { method: string; path: string; status: number; body: string }) => void;
};

export type AuthenticatedUser = {
  id: string;
  role?: AuthRole | null;
  email?: string | null;
  twoFactorEnabled?: boolean | null;
};

export type AuthContextVariables = {
  authUser?: AuthenticatedUser;
  authSession?: unknown;
  requestId?: string;
};

export type AuthFailure = {
  ok: false;
  status: 401 | 403;
  error: string;
  errorCode?: ErrorCode;
};

export type AuthMiddleware = MiddlewareHandler<{
  Variables: AuthContextVariables;
}>;
