import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const execute = promisify(execFile);
export function containerSmokeArguments(image: string, app: string, name: string, profile = "first") {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./:@-]+$/.test(image) || !["api", "web", "admin"].includes(app)) throw new Error("Expected an image reference and api, web or admin");
  if (!["first", "second"].includes(profile)) throw new Error("Invalid smoke test configuration");
  const environment: Record<string, string> = app === "api" ? {
    NODE_ENV: "test", PORT: "8787", DATABASE_URL: "postgres://postgres@127.0.0.1:1/container_smoke_test",
    APP_URL: "http://localhost:3100", ADMIN_APP_URL: "http://localhost:3101", API_URL: "http://localhost:8787",
    BETTER_AUTH_SECRET: "container-smoke-not-a-production-secret", JWT_SECRET: "container-smoke-not-a-production-secret",
    DODO_PAYMENTS_API_KEY: "container-smoke-fixture", DODO_PAYMENTS_WEBHOOK_SECRET: "container-smoke-fixture", ADMIN_PORTAL_TOTP_REQUIRED: "false",
    AZURE_PRIVACY_EXPORT_STORAGE_CONNECTION_STRING: "UseDevelopmentStorage=true",
  } : {
    NEXT_PUBLIC_APP_URL: `https://${app}.${profile}.example.test`,
    NEXT_PUBLIC_APP_NAME: `Smoke ${profile}`,
    NEXT_PUBLIC_API_URL: `https://api.${profile}.example.test`,
    NEXT_PUBLIC_ADMIN_APP_URL: `https://admin.${profile}.example.test`,
    NEXT_PUBLIC_MAIN_APP_URL: `https://web.${profile}.example.test`,
  };
  return ["run", "--detach", "--name", name, "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    ...Object.entries(environment).flatMap(([key, value]) => ["--env", `${key}=${value}`]), image];
}

export async function verifyContainerImage(image: string, app: string) {
  const port = app === "api" ? 8787 : app === "web" ? 3100 : 3101;
  const docker = (args: string[]) => execute("docker", args, { timeout: 45_000, maxBuffer: 1024 * 1024 });
  const runtime = app === "api" ? "bun" : "node";
  const probe = `
    (async () => {
      if (process.getuid() === 0) throw new Error("Container runs as root");
      const paths = ${JSON.stringify(app === "api" ? [["/health", 200], ["/ready", 503]] : [["/health", 200], ["/ready", 200], ["/en/login", 200]])};
      for (const [path, expected] of paths) {
        const response = await fetch("http://127.0.0.1:${port}" + path, { signal: AbortSignal.timeout(10_000), redirect: "manual" });
        if (response.status !== expected) throw new Error(path + " returned " + response.status + ", expected " + expected);
        const body = await response.text();
        if (path === "/en/login") {
          if (!body.includes(process.env.NEXT_PUBLIC_API_URL) || !body.includes(process.env.NEXT_PUBLIC_APP_URL)) {
            throw new Error("Login did not render the runtime public configuration");
          }
          if (!response.headers.get("content-security-policy")?.includes(process.env.NEXT_PUBLIC_API_URL)) {
            throw new Error("CSP does not allow the runtime API URL");
          }
          if (body.includes("https://build.invalid")) throw new Error("Build configuration leaked into runtime HTML");
        }
      }
      if (${JSON.stringify(app)} !== "api") {
        const canonical = new URL(process.env.NEXT_PUBLIC_APP_URL);
        if (canonical.protocol !== "https:") throw new Error("Production frontend smoke checks require an HTTPS canonical origin");
        const path = "/nl/login?callbackUrl=%2Fnl%2Fsettings";
        const browserRequest = (host) => new Promise((resolve, reject) => {
          const request = require("node:http").get({
            hostname: "127.0.0.1", port: ${port}, path, headers: { host }, timeout: 10_000,
          }, response => {
            response.on("error", reject);
            response.on("end", () => resolve({ status: response.statusCode, location: response.headers.location }));
            response.resume();
          });
          request.on("error", reject);
          request.on("timeout", () => request.destroy(new Error("Browser-origin probe timed out")));
        });
        const alias = await browserRequest("${app}.environment.region.azurecontainerapps.io");
        if (alias.status !== 307 || alias.location !== new URL(path, canonical).toString()) {
          throw new Error("Azure browser alias did not redirect to the canonical login: status=" + alias.status + " location=" + alias.location);
        }
        const login = await browserRequest(canonical.host);
        if (login.status !== 200) throw new Error("Canonical login returned " + login.status);
      }
    })().catch(error => { console.error(error.message); process.exit(1); });
  `;
  for (const profile of app === "api" ? ["first"] : ["first", "second"]) {
    const name = `foundation-smoke-${crypto.randomUUID()}`;
    try {
      await docker(containerSmokeArguments(image, app, name, profile));
      for (let attempt = 0; ; attempt++) {
        try { await docker(["exec", name, runtime, "-e", probe]); break; }
        catch (error) {
          if (attempt >= 9) throw error;
          await new Promise(resolve => setTimeout(resolve, 1_000));
        }
      }
      console.log(`${app} finished image passed HTTP and non-root checks (${profile})`);
    } finally {
      await docker(["rm", "--force", name]).catch(() => undefined);
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verifyContainerImage(process.argv[2] ?? "", process.argv[3] ?? "");
}
