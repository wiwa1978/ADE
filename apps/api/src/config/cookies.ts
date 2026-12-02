import { env } from "../env";

/**
 * Session cookies are Secure whenever the API is served over https, not only in production,
 * so staging/preview deploys never issue cookies without the Secure flag. This also keeps the
 * cookie attribute aligned with Better Auth's `__Secure-` name prefix.
 */
export function useSecureCookies(): boolean {
  return env.NODE_ENV === "production" || new URL(env.API_URL).protocol === "https:";
}
