import { execFileSync } from "node:child_process";
import { dockerBuildInputs, productionDeploymentScope, type ProductionDeploymentScope } from "./production-deploy-scope";
import { lastProductionRelease } from "./last-production-release";

const workflowGlob = new Bun.Glob("*.yml");
const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
const immutableAction = /^[\w.-]+\/[\w.-]+@[a-f0-9]{40}(?:\s+#\s+.+)?$/;
const failures: string[] = [];

for await (const fileName of workflowGlob.scan({ cwd: workflowDirectory.pathname, onlyFiles: true })) {
  const source = await Bun.file(new URL(fileName, workflowDirectory)).text();
  const workflow = Bun.YAML.parse(source) as { jobs: Record<string, { steps?: Array<{ name?: string; run?: string; shell?: string }> }> };
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (!step.run || (step.shell && step.shell !== "bash")) continue;
      try {
        execFileSync("bash", ["-n"], { input: step.run.replace(/\$\{\{[\s\S]*?\}\}/g, "expression"), stdio: ["pipe", "pipe", "pipe"] });
      } catch {
        failures.push(`${fileName}: invalid shell syntax in ${step.name ?? "unnamed step"}`);
      }
    }
  }
  for (const [index, line] of source.split("\n").entries()) {
    const action = line.match(/^\s*uses:\s*(\S+(?:\s+#\s+.+)?)\s*$/)?.[1];
    if (!action || action.startsWith("./")) continue;
    if (!immutableAction.test(action)) failures.push(`${fileName}:${index + 1}: ${action}`);
  }
}
const none = { deployApi: false, deployWeb: false, deployAdmin: false, runMigrations: false, configureAlerts: false, anyDeploy: false };
const allApps = { ...none, deployApi: true, deployWeb: true, deployAdmin: true, anyDeploy: true };
const scopeCases: Array<{ name: string; paths: string[]; expected: Partial<ProductionDeploymentScope> }> = [
  { name: "README only", paths: ["README.md"], expected: none },
  { name: "documentation and tests only", paths: ["docs/operations/recovery.md", "apps/web/tests/messages.test.ts", "apps/web/src/lib/example.test.ts"], expected: none },
  { name: "web runtime", paths: ["apps/web/src/app/globals.css"], expected: { ...none, deployWeb: true, anyDeploy: true } },
  { name: "admin runtime", paths: ["apps/admin/src/app/page.tsx"], expected: { ...none, deployAdmin: true, anyDeploy: true } },
  { name: "API container", paths: ["apps/api/Dockerfile"], expected: { ...none, deployApi: true, anyDeploy: true } },
  { name: "API runtime", paths: ["apps/api/src/server.ts"], expected: { ...none, deployApi: true, anyDeploy: true } },
  { name: "shared contracts", paths: ["packages/contracts/src/index.ts"], expected: allApps },
  { name: "frontend shared", paths: ["packages/frontend-shared/src/index.ts"], expected: { ...none, deployWeb: true, deployAdmin: true, anyDeploy: true } },
  { name: "server auth", paths: ["packages/auth-core/src/index.ts"], expected: { ...none, deployApi: true, anyDeploy: true } },
  { name: "client auth", paths: ["packages/auth-client/src/index.ts"], expected: { ...none, deployWeb: true, deployAdmin: true, anyDeploy: true } },
  { name: "root dependency lock", paths: ["bun.lock"], expected: { ...allApps, runMigrations: true } },
  // Whether a patch also rebuilds images depends on whether the product's Dockerfiles copy patches/.
  { name: "dependency patch", paths: ["patches/package.patch"], expected: { runMigrations: true, anyDeploy: true } },
  { name: "generated platform migration", paths: ["packages/platform-db/drizzle/0045_example.sql"], expected: { ...none, runMigrations: true, anyDeploy: true } },
  { name: "migration runner", paths: ["scripts/drizzle-database-url.ts"], expected: { ...none, runMigrations: true, anyDeploy: true } },
  { name: "database schema", paths: ["packages/platform-db/src/schema/auth.ts"], expected: { ...none, deployApi: true, runMigrations: true, anyDeploy: true } },
  { name: "infrastructure only", paths: ["infra/main.bicep"], expected: none },
  { name: "monitoring only", paths: ["infra/operational-alerts.bicep"], expected: { ...none, configureAlerts: true, anyDeploy: true } },
  { name: "release policy", paths: [".github/workflows/deploy-production.yml"], expected: { ...allApps, runMigrations: true, configureAlerts: true } },
  { name: "cross-app rename/deletion", paths: ["apps/web/src/old.ts", "apps/admin/src/new.ts"], expected: { ...none, deployWeb: true, deployAdmin: true, anyDeploy: true } },
];
const parsedInputs = dockerBuildInputs("COPY --from=build /app /app\nCOPY --chown=node:node packages/example ./packages/example\nCOPY package.json bun.lock ./");
if (JSON.stringify(parsedInputs) !== JSON.stringify(["packages/example", "package.json", "bun.lock"])) failures.push("Docker COPY input parsing must exclude inter-stage copies and retain shared paths.");
for (const source of ['COPY ["src", "dest"]', 'COPY $SOURCE .', 'COPY packages/* ./packages']) {
  let rejected = false;
  try { dockerBuildInputs(source); } catch { rejected = true; }
  if (!rejected) failures.push(`Unsupported COPY syntax must fail closed: ${source}`);
}

for (const scopeCase of scopeCases) {
  const actual = productionDeploymentScope(scopeCase.paths);
  const matches = (Object.keys(scopeCase.expected) as Array<keyof ProductionDeploymentScope>)
    .every((key) => actual[key] === scopeCase.expected[key]);
  if (!matches) {
    failures.push(`deployment scope ${scopeCase.name}: expected ${JSON.stringify(scopeCase.expected)}, received ${JSON.stringify(actual)}`);
  }
}

const deployedSha = "a".repeat(40);
const baseline = await lastProductionRelease("fixture/app", async <T>(path: string): Promise<T> => {
  const data = path.includes("/workflows/")
    ? { workflow_runs: [{ id: 3, head_sha: "c".repeat(40) }, { id: 2, head_sha: "b".repeat(40) }, { id: 1, head_sha: "d".repeat(40), display_title: `Production release ${deployedSha}` }] }
    : { jobs: [{ name: "deploy", conclusion: path.includes("/runs/1/") ? "success" : "skipped" }] };
  return data as T;
});
if (baseline !== deployedSha) failures.push("Release baseline must skip no-op runs and use the application SHA, not the newer workflow SHA.");
for (const display_title of [undefined, "Azure App Deploy to Production", "Production release invalid"]) {
  const legacy = await lastProductionRelease("fixture/app", async <T>(path: string): Promise<T> => (path.includes("/workflows/")
    ? { workflow_runs: [{ id: 1, head_sha: deployedSha, display_title }] }
    : { jobs: [{ name: "deploy", conclusion: "success" }] }) as T);
  if (legacy !== null) failures.push("An unrecorded application release must require a full deployment, never a workflow SHA fallback.");
}
for (const conclusion of ["failure", "cancelled", "timed_out"]) {
  const partial = await lastProductionRelease("fixture/app", async <T>(path: string): Promise<T> => (path.includes("/workflows/")
    ? { workflow_runs: [{ id: 2, display_title: `Production release ${"b".repeat(40)}` }, { id: 1, display_title: `Production release ${deployedSha}` }] }
    : { jobs: [{ name: "deploy", conclusion: path.includes("/runs/2/") ? conclusion : "success" }] }) as T);
  if (partial !== null) failures.push("A partial failed release must force full recovery, including after code is reverted.");
}
const deploymentWorkflow = await Bun.file(new URL("deploy-production.yml", workflowDirectory)).text();
const ciWorkflow = await Bun.file(new URL("test.yml", workflowDirectory)).text();
for (const app of ["api", "web", "admin"]) {
  const block = ciWorkflow.split(`- name: Build and verify ${app} production container\n`)[1]?.split("\n      - name:")[0];
  if (!block?.includes(`if: steps.build-scope.outputs.deploy_${app} == 'true'`)) failures.push(`CI ${app} container build must respect deployment scope`);
}
if (!deploymentWorkflow.includes("run-name: Production release ${{ github.event.workflow_run.head_sha || github.sha }}")) failures.push("Deployment must record the actual application SHA in its run name.");
const parallelBuildBlock = deploymentWorkflow.split("- name: Build and push selected images\n")[1]?.split("\n      - name:")[0];
for (const gate of ["deploy_api", "deploy_web", "deploy_admin"]) {
  if (!parallelBuildBlock?.includes(`needs.changes.outputs.${gate}`)) failures.push(`Build and push selected images must respect ${gate}`);
}
for (const [step, gate] of [
  ["Deploy API image", "deploy_api"], ["Deploy web image", "deploy_web"], ["Deploy admin image", "deploy_admin"],
  ["Run database migrations", "run_migrations"], ["Add temporary PostgreSQL firewall rule", "run_migrations"],
  ["Refresh Dodo webhook signing secret", "deploy_api"], ["Verify and enable Dodo webhook", "deploy_api"],
  ["Configure operational backlog and heartbeat alert", "configure_alerts"],
]) {
  const block = deploymentWorkflow.split(`- name: ${step}\n`)[1]?.split("\n      - name:")[0];
  if (!block?.includes(`if: needs.changes.outputs.${gate} == 'true'`)) failures.push(`${step} must respect ${gate}`);
}
if (!deploymentWorkflow.includes("Verify selected deployment images") || deploymentWorkflow.includes("Verify atomic deployment images")) failures.push("Image verification must permit unchanged apps to retain their existing release.");
if (!deploymentWorkflow.includes("git diff --no-renames")) failures.push("Deployment diff must include both sides of renames.");
const missingBaseline = await lastProductionRelease("fixture/app", async <T>(): Promise<T> => ({ workflow_runs: [] }) as T);
if (missingBaseline !== null) failures.push("Missing release history must require a full deployment.");
let baselineFailureRejected = false;
try { await lastProductionRelease("fixture/app", async () => { throw new Error("Unavailable"); }); }
catch { baselineFailureRejected = true; }
if (!baselineFailureRejected) failures.push("GitHub lookup failure must fail closed.");

if (failures.length > 0) {
  console.error("Workflow validation failed:\n" + failures.join("\n"));
  process.exit(1);
}

console.log("Workflow action pins and production deployment scope rules are valid.");
