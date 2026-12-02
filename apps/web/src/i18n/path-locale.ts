import { routing, type Locale } from "./routing";

export function getPathLocale(pathname: string): {
  activeLocale: Locale;
  pathWithoutLocale: string;
  hasLocale: boolean;
} {
  const [, firstSegment] = pathname.split("/");
  const hasLocale = routing.locales.includes(firstSegment as Locale);
  const activeLocale = hasLocale ? (firstSegment as Locale) : routing.defaultLocale;
  const pathWithoutLocale = hasLocale
    ? pathname.slice(firstSegment.length + 1) || "/"
    : pathname;

  return { activeLocale, pathWithoutLocale, hasLocale };
}

export function getInternalNavigationPath(path: string): string {
  const [pathname, suffix = ""] = path.split(/(?=[?#])/, 2);
  const { pathWithoutLocale } = getPathLocale(pathname);

  return pathWithoutLocale + suffix;
}
