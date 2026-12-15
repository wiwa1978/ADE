import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function readWorkflow(name: string) {
  return readFileSync(join(process.cwd(), "../../.github/workflows", name), "utf8");
}

function getStep(workflow: string, name: string) {
  const marker = `      - name: ${name}\n`;
  const start = workflow.indexOf(marker);
  const next = workflow.indexOf("\n      - name:", start + marker.length);
  expect(start).toBeGreaterThan(-1);
  return workflow.slice(start, next === -1 ? undefined : next);
}

describe("Coolify development deployment", () => {
  const workflow = readWorkflow("deploy-dev-coolify.yml");

  it("deploys main's exact commit on the home runner and waits for Coolify", () => {
    expect(workflow).toContain("branches:\n      - main");
    expect(workflow).not.toContain("      - dev");
    expect(workflow).toContain("runs-on: [self-hosted, Linux, X64, home]");
    expect(workflow).toContain("git_commit_sha: $sha");
    expect(workflow).toContain("/api/v1/deployments/${DEPLOYMENT_UUID}");
    expect(workflow).toContain('"${commit}" != "${EXPECTED_SHA}"');
  });

  it("verifies configured public endpoints without logging redirect tokens", () => {
    const step = getStep(workflow, "Check public dev endpoints");
    expect(step).toContain("DEV_PUBLIC_WEB_URL");
    expect(step).toContain("DEV_PUBLIC_ADMIN_URL");
    expect(step).toContain("DEV_PUBLIC_API_URL");
    expect(step).toContain("wymedia.cloudflareaccess.com/cdn-cgi/access/login/");
    expect(step).not.toContain('echo "${redirect_url}"');
  });

  it("treats the configured Cloudflare Access login redirect as a reachable protected endpoint", () => {
    const step = getStep(workflow, "Check public dev endpoints");
    const script = step.split("\n        run: |\n")[1]?.split("\n").map(line => line.slice(10)).join("\n");
    if (!script) throw new Error("Missing public endpoint check script");

    const directory = mkdtempSync(join(tmpdir(), "coolify-readiness-"));
    try {
      const calls = join(directory, "calls");
      writeFileSync(join(directory, "curl"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\ncase "$*" in *api.example.test/ready*) printf "%s\\t%s" "${HTTP_API_STATUS:-200}" "${HTTP_API_REDIRECT:-}";; *) printf "%s\\t%s" "${HTTP_PUBLIC_STATUS:-200}" "${HTTP_PUBLIC_REDIRECT:-}";; esac\n');
      writeFileSync(join(directory, "sleep"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(directory, "curl"), 0o755);
      chmodSync(join(directory, "sleep"), 0o755);
      const env = {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: calls,
        DEV_PUBLIC_WEB_URL: "https://web.example.test",
        DEV_PUBLIC_ADMIN_URL: "https://admin.example.test",
        DEV_PUBLIC_API_URL: "https://api.example.test",
      };
      const accessProtected = spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        env: {
          ...env,
          HTTP_PUBLIC_STATUS: "302",
          HTTP_PUBLIC_REDIRECT: "https://wymedia.cloudflareaccess.com/cdn-cgi/access/login/web.example.test",
          HTTP_API_STATUS: "302",
          HTTP_API_REDIRECT: "https://wymedia.cloudflareaccess.com/cdn-cgi/access/login/api.example.test",
        },
      });
      expect(accessProtected.status).toBe(0);
      const requested = readFileSync(calls, "utf8");
      expect(requested).toContain("https://web.example.test/en/login");
      expect(requested).toContain("https://admin.example.test/en/login");
      expect(requested).toContain("https://api.example.test/ready");

      const unhealthy = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...env, HTTP_API_STATUS: "503" } });
      expect(unhealthy.status).toBe(1);
      expect(unhealthy.stderr).toContain("Public dev endpoints did not become ready.");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("shares the development cookie across app subdomains and uses internal API requests", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");
    expect(compose).toContain("APP_DEPLOYMENT_ENVIRONMENT: development");
    expect(compose).toContain("COOKIE_DOMAIN: ${COOKIE_DOMAIN:-wauters.dev}");
    expect(compose).toContain('ADMIN_PORTAL_TOTP_REQUIRED: "false"');
    expect(compose.match(/^\s+INTERNAL_API_URL: http:\/\/api:8787$/gm)).toHaveLength(2);
    expect(compose).toContain('command: ["bun", "--cwd", "apps/api", "src/worker.ts"]');
  });

  it("allows the canonical web origin through the proxied ADE runtime's mutation guard", () => {
    const compose = readFileSync(join(process.cwd(), "../../docker-compose.coolify.yml"), "utf8");
    const runtime = compose.split("\n  ade-runtime:\n")[1]?.split("\nvolumes:")[0];
    expect(runtime).toContain("ADE_EXTRA_ORIGINS: ${APP_URL}");
  });
});
