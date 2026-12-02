import type { SignInInput } from "@/schemas";

type UserWithRole = {
  role?: string | null;
};

export const WEB_LOGIN_FORBIDDEN_ERROR_CODE = "WEB_LOGIN_FORBIDDEN";

export function getPasswordSignInRequest(values: SignInInput, rememberMeEnabled: boolean) {
  return {
    email: values.email,
    password: values.password,
    ...(rememberMeEnabled && { rememberMe: values.rememberMe }),
  };
}

const TRANSIENT_AUTH_RETRY_DELAYS_MS = [1_000, 1_000, 1_000, 1_000, 1_000] as const;

function isTransientAuthNetworkError(error: unknown) {
  return error instanceof TypeError && error.message === "Failed to fetch";
}

export async function retryTransientAuthRequest<T>(request: () => Promise<T>): Promise<T> {
  for (const delayMs of TRANSIENT_AUTH_RETRY_DELAYS_MS) {
    try {
      return await request();
    } catch (error) {
      if (!isTransientAuthNetworkError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return request();
}

export function getWebLoginAccessDecision(user: UserWithRole | null | undefined) {
  if (user?.role === "user") {
    return { allowed: true } as const;
  }

  return {
    allowed: false,
    errorCode: WEB_LOGIN_FORBIDDEN_ERROR_CODE,
  } as const;
}
