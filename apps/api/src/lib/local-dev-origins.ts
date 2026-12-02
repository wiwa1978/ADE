/** In development, accept localhost and 127.0.0.1 interchangeably (matches CORS middleware). */
export function expandLocalDevOriginAliases(origins: readonly string[]): string[] {
  const expanded = new Set(origins);

  if (process.env.NODE_ENV === "production") {
    return [...expanded];
  }

  for (const origin of origins) {
    try {
      const url = new URL(origin);
      const port = url.port ? `:${url.port}` : "";

      if (url.hostname === "localhost") {
        expanded.add(`${url.protocol}//127.0.0.1${port}`);
      } else if (url.hostname === "127.0.0.1") {
        expanded.add(`${url.protocol}//localhost${port}`);
      }
    } catch {
      // ignore invalid URLs in the configured list
    }
  }

  return [...expanded];
}
