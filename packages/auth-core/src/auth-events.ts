import type { Context } from "hono";

import type { AuthContextVariables, AuthModuleOptions } from "./types";

export function redactAuthLogBody(body: string) {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;

    for (const key of ["email", "password", "newPassword", "token", "refreshToken", "accessToken"]) {
      if (key in parsed) {
        parsed[key] = "[redacted]";
      }
    }

    return JSON.stringify(parsed).slice(0, 200);
  } catch {
    return body.slice(0, 200);
  }
}

function recordFromPayload(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseAuthenticationPayload(body: string) {
  try {
    const root = recordFromPayload(JSON.parse(body));
    const data = recordFromPayload(root?.data);
    const user = recordFromPayload(root?.user) ?? recordFromPayload(data?.user);
    const error = recordFromPayload(root?.error);
    return {
      userId: typeof user?.id === "string" ? user.id : null,
      errorCode: typeof error?.code === "string" ? error.code : typeof root?.code === "string" ? root.code : null,
      errorMessage: typeof error?.message === "string" ? error.message : typeof root?.message === "string" ? root.message : null,
    };
  } catch {
    return { userId: null, errorCode: null, errorMessage: null };
  }
}

export function createAuthenticationNotifier(
  options: Pick<AuthModuleOptions, "onAuthenticationEvent" | "resolveClientIp">,
) {
  return async function notifyAuthentication(
    c: Context<{ Variables: AuthContextVariables }>,
    event: {
      outcome: "success" | "failure";
      source: "web" | "mobile";
      userId?: string | null;
      statusCode: number;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ) {
    if (!options.onAuthenticationEvent) return;
    try {
      await options.onAuthenticationEvent({
        ...event,
        requestId: c.get("requestId") ?? null,
        ip: options.resolveClientIp?.(c.req.raw.headers) ?? null,
        userAgent: c.req.header("user-agent") ?? null,
      });
    } catch {
      // Observability failures must never change authentication behavior.
    }
  };
}
