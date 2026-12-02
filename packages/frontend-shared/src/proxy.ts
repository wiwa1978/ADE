/**
 * The parts of the Next proxy (middleware) that `apps/web` and `apps/admin` genuinely share.
 * Everything else about the two proxies differs on purpose: web gates a list of authenticated
 * routes on cookie presence alone, while admin uses its own cookie prefix and additionally
 * verifies the session against the API before letting a request through.
 */

/** Generated Azure browser aliases must use the canonical auth/cookie origin. */
export function canonicalBrowserUrl(requestUrl: string, appUrl: string | undefined, nodeEnv: string | undefined, requestHost?: string | null): URL | null {
  if (nodeEnv !== "production" || !appUrl) return null;
  const request = new URL(requestUrl);
  const canonical = new URL(appUrl);
  // Standalone Next.js can construct request.url with the internal container host.
  const hostname = requestHost?.split(":")[0].toLowerCase() ?? request.hostname;
  if (!hostname.endsWith(".azurecontainerapps.io") || hostname === canonical.hostname) return null;
  if (canonical.protocol !== "https:") throw new Error("The production canonical application URL must use HTTPS");
  request.protocol = canonical.protocol;
  request.host = canonical.host;
  request.port = canonical.port;
  return request;
}

/** True when the locale-stripped path is one of `prefixes` or lives beneath one of them. */
export function matchesRoutePrefix(pathWithoutLocale: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    (prefix) => pathWithoutLocale === prefix || pathWithoutLocale.startsWith(prefix + "/"),
  );
}

/** Builds the locale-aware login URL, carrying the blocked path back as `callbackUrl`. */
export function loginRedirectUrl(options: {
  requestUrl: string;
  locale: string;
  callbackUrl?: string;
}): URL {
  const url = new URL(`/${options.locale}/login`, options.requestUrl);
  if (options.callbackUrl) {
    url.searchParams.set("callbackUrl", options.callbackUrl);
  }
  return url;
}

/** Generates a 128-bit base64 CSP nonce for per-request Next.js script tags. */
export function createCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** Builds a consistent Content-Security-Policy header shared across Next.js apps. */
export function buildContentSecurityPolicy(options: {
  nonce: string;
  apiUrl?: string;
  isProduction: boolean;
  allowBlobImages?: boolean;
}): string {
  const connectSrc = ["'self'", options.apiUrl]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.replace(/\/$/, ""));

  const imgSrc = [
    "'self'",
    "data:",
    ...(options.allowBlobImages ? ["blob:"] : []),
    "https://lh3.googleusercontent.com",
    "https://avatars.githubusercontent.com",
  ];

  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    options.isProduction
      ? `script-src 'self' 'nonce-${options.nonce}'`
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSrc.join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    "form-action 'self'",
    ...(options.isProduction ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
