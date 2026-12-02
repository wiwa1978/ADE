import { Hono } from "hono";
import type { AppEnv } from "../context";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

function getAdeRuntimeBaseUrl(): string {
  const configured = process.env.INTERNAL_ADE_URL?.trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  return "http://127.0.0.1:4319";
}

export function createAdeProxyRouter(): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.all("/*", async (c) => {
    const authUser = c.get("authUser");
    if (!authUser) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const incomingUrl = new URL(c.req.url);
    const subPath = incomingUrl.pathname.replace(/^\/api\/ade/, "") || "/";
    const targetUrl = `${getAdeRuntimeBaseUrl()}/api${subPath}${incomingUrl.search}`;

    const headers = new Headers();
    c.req.raw.headers.forEach((value, key) => {
      if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    });
    headers.set("x-ade-user-id", authUser.id);
    if (authUser.email) {
      headers.set("x-ade-user-email", authUser.email);
    }

    const method = c.req.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";

    try {
      const upstream = await fetch(targetUrl, {
        method,
        headers,
        body: hasBody ? c.req.raw.body : undefined,
        // @ts-expect-error Bun/Node fetch supports duplex for streaming request bodies
        duplex: hasBody ? "half" : undefined,
        signal: c.req.raw.signal,
      });

      const responseHeaders = new Headers();
      upstream.headers.forEach((value, key) => {
        if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
          responseHeaders.set(key, value);
        }
      });

      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "ADE runtime unreachable";
      return c.json({ error: `ADE runtime proxy error: ${message}` }, 502);
    }
  });

  return router;
}
