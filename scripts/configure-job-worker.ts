import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const containerSchema = z.looseObject({
  name: z.string(),
  image: z.string(),
  env: z.array(z.looseObject({ name: z.string() })).optional(),
});
const templateSchema = z.looseObject({
  containers: z.array(containerSchema),
  scale: z.looseObject({ minReplicas: z.number().optional(), cooldownPeriod: z.number().optional(), pollingInterval: z.number().optional() }).optional(),
});

export function withJobWorker(input: unknown) {
  const template = templateSchema.parse(input);
  const api = template.containers.find((container) => container.name === "api");
  if (!api) throw new Error("The API container is required to configure the worker");
  const scale = { ...template.scale, minReplicas: Math.max(1, template.scale?.minReplicas ?? 1) };
  delete scale.cooldownPeriod;
  delete scale.pollingInterval;
  return {
    ...template, scale,
    containers: [
      api,
      ...template.containers.filter((container) => container.name !== "api" && container.name !== "worker"),
      {
        name: "worker",
        image: api.image,
        command: ["bun", "--cwd", "apps/api", "src/worker.ts"],
        env: [...(api.env ?? []).filter((entry) => entry.name !== "WORKER_HEALTH_PORT"), { name: "WORKER_HEALTH_PORT", value: "8788" }],
        resources: { cpu: 0.5, memory: "1Gi" },
        probes: [
          { type: "Liveness", httpGet: { path: "/health", port: 8788 }, initialDelaySeconds: 30, periodSeconds: 30, timeoutSeconds: 5, failureThreshold: 3 },
          { type: "Readiness", httpGet: { path: "/ready", port: 8788 }, initialDelaySeconds: 10, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 3, successThreshold: 1 },
        ],
      },
    ],
  };
}

export async function configureJobWorker(resourceGroup: string, appName: string) {
  const app = z.object({ id: z.string(), properties: z.object({ template: z.unknown() }) }).parse(JSON.parse(
    execFileSync("az", ["containerapp", "show", "--resource-group", resourceGroup, "--name", appName, "--output", "json"], { encoding: "utf8" }),
  ));
  const directory = mkdtempSync(join(tmpdir(), "job-worker-"));
  const file = join(directory, "patch.json");
  try {
    const template = withJobWorker(app.properties.template);
    const workerImage = template.containers[0].image;
    writeFileSync(file, JSON.stringify({ properties: { template } }), { mode: 0o600 });
    execFileSync("az", ["rest", "--method", "patch", "--url", `https://management.azure.com${app.id}?api-version=2024-03-01`, "--body", `@${file}`, "--output", "none"], { encoding: "utf8" });
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = z.object({ properties: z.object({
        latestRevisionName: z.string().min(1), provisioningState: z.string(), template: templateSchema,
      }) }).parse(JSON.parse(
        execFileSync("az", ["containerapp", "show", "--resource-group", resourceGroup, "--name", appName, "--output", "json"], { encoding: "utf8" }),
      ));
      if (["Failed", "Canceled"].includes(result.properties.provisioningState)) {
        throw new Error(`Worker configuration for ${appName} ${result.properties.provisioningState.toLowerCase()}`);
      }
      if (result.properties.provisioningState === "Succeeded"
        && result.properties.template.containers.some((container) => container.name === "worker" && container.image === workerImage)) {
        return result.properties.latestRevisionName;
      }
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    throw new Error(`Worker configuration for ${appName} did not complete within ten minutes`);
  } finally {
    rmSync(file, { force: true });
    rmdirSync(directory);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [resourceGroup, appName] = process.argv.slice(2);
  if (!resourceGroup || !appName) throw new Error("Usage: bun scripts/configure-job-worker.ts <resource-group> <api-app-name>");
  console.log(await configureJobWorker(resourceGroup, appName));
}
