"use client";

import { toast } from "@platform/frontend-shared/toast";

import { createWebUserAuthClient } from "@platform/auth-client/web-user";

import { env } from "@/env";
import { authConfig } from "@/config/auth";
import { clientLogger } from "./client-logger";
import { useIsHydrated } from "@/hooks/use-hydrated";

function normalizeBaseUrl(url: string) {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

function isHandledAuthError(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }

  const code = (error as { code?: unknown }).code;
  return code === "EMAIL_NOT_VERIFIED"
    || code === "INVALID_EMAIL_OR_PASSWORD"
    || code === "INVALID_CREDENTIALS";
}

function summarizeAuthClientError(error: unknown) {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }

  if (!error || typeof error !== "object") {
    return { error };
  }

  const record = error as Record<string, unknown>;
  return {
    code: record.code,
    message: record.message,
    status: record.status,
    statusText: record.statusText,
  };
}

function summarizeAuthClientContext(context: unknown) {
  if (!context || typeof context !== "object") {
    return undefined;
  }

  const request = (context as { request?: unknown }).request;
  if (!request || typeof request !== "object") {
    return undefined;
  }

  const record = request as Record<string, unknown>;
  return {
    requestUrl: record.url,
    requestMethod: record.method,
  };
}

const authBaseURL = `${normalizeBaseUrl(env.NEXT_PUBLIC_API_URL || env.NEXT_PUBLIC_APP_URL)}/auth`;

export const authClient = createWebUserAuthClient({
  baseURL: authBaseURL,
  features: {
    billing: true,
    twoFactor: authConfig.enableTwoFactor,
    passkeys: authConfig.enablePasskeys,
    magicLink: authConfig.enableMagicLink,
  },
  onError({ error, context }) {
    if (isHandledAuthError(error)) {
      return;
    }

    clientLogger.error("[auth-client] Request failed", {
      baseURL: authBaseURL,
      error: summarizeAuthClientError(error),
      ...summarizeAuthClientContext(context),
    });

    if ((error as { status?: number } | undefined)?.status === 429) {
      toast.error("Too many requests. Please try again later.");
    }
  },
});

export function useHydratedSession() {
  const session = authClient.useSession();
  const isHydrated = useIsHydrated();
  return { ...session, data: isHydrated ? session.data : null };
}

export const {
  signIn,
  signUp,
  signOut,
  useSession,
  getSession,
  updateUser,
  changePassword,
  changeEmail,
  requestPasswordReset,
  resetPassword,
  listSessions,
  revokeSession,
  revokeSessions,
  deleteUser,
  linkSocial,
  unlinkAccount,
  listAccounts,
  twoFactor,
  passkey,
  magicLink,
} = authClient;
