"use client";

import { toast } from "@platform/frontend-shared/toast";

import { createWebAdminAuthClient } from "@platform/auth-client/web-admin";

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
  return code === "EMAIL_NOT_VERIFIED" || code === "INVALID_EMAIL_OR_PASSWORD";
}

const authBaseURL = `${normalizeBaseUrl(env.NEXT_PUBLIC_API_URL || env.NEXT_PUBLIC_APP_URL)}/admin-auth`;

export const authClient = createWebAdminAuthClient({
  baseURL: authBaseURL,
  features: {
    billing: false,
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
      error,
      context,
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
  admin,
} = authClient;
