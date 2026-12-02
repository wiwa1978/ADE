export { cn } from "@platform/frontend-shared/cn";

/**
 * Removes a leading locale (e.g. /en, /fr, /nl) from a path, if present.
 * Example: /en/dashboard -> /dashboard
 */
export function stripLocaleFromPath(path: string): string {
  return path.replace(/^\/(en|fr|nl)(?=\/)/, "");
}

/**
 * Removes a leading locale (e.g. /en, /fr, /nl) from a path and returns path segments.
 * Example: /en/billing -> ["billing", "purchase"]
 * Example: /en/dashboard -> ["dashboard"]
 */
export function getPathSegments(path: string): string[] {
  const strippedPath = stripLocaleFromPath(path);
  return strippedPath
    .split("/")
    .filter(Boolean)
    .filter((segment) => segment !== "admin");
}
