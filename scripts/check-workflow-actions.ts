import { execFileSync } from "node:child_process";
import { containerBuildScope, dockerBuildInputs, type ContainerBuildScope } from "./container-build-scope";

const workflowGlob = new Bun.Glob("*.yml");
const workflowDirectory = new URL("../.github/workflows/", import.meta.url);
const immutableAction = /^[\w.-]+\/[\w.-]+@[a-f0-9]{40}(?:\s+#\s+.+)?$/;
const failures: string[] = [];
const workflowSources = new Map<string, string>();

for await (const fileName of workflowGlob.scan({ cwd: workflowDirectory.pathname, onlyFiles: true })) {
  const source = await Bun.file(new URL(fileName, workflowDirectory)).text();
  workflowSources.set(fileName, source);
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

const none: ContainerBuildScope = { buildApi: false, buildWeb: false, buildAdmin: false };
const cases: Array<{ name: string; paths: string[]; expected: ContainerBuildScope }> = [
  { name: "documentation only", paths: ["README.md", "docs/operations/background-jobs.md"], expected: none },
  { name: "test-only change", paths: ["apps/web/tests/config/navigation.test.ts"], expected: none },
  { name: "web runtime", paths: ["apps/web/src/app/globals.css"], expected: { ...none, buildWeb: true } },
  { name: "admin runtime", paths: ["apps/admin/src/app/page.tsx"], expected: { ...none, buildAdmin: true } },
  { name: "API runtime", paths: ["apps/api/src/server.ts"], expected: { ...none, buildApi: true } },
  { name: "shared contracts", paths: ["packages/contracts/src/index.ts"], expected: { buildApi: true, buildWeb: true, buildAdmin: true } },
  { name: "frontend shared", paths: ["packages/frontend-shared/src/index.ts"], expected: { ...none, buildWeb: true, buildAdmin: true } },
  { name: "server auth", paths: ["packages/auth-core/src/index.ts"], expected: { ...none, buildApi: true } },
  { name: "dependency lock", paths: ["bun.lock"], expected: { buildApi: true, buildWeb: true, buildAdmin: true } },
];

for (const testCase of cases) {
  const actual = containerBuildScope(testCase.paths);
  if (JSON.stringify(actual) !== JSON.stringify(testCase.expected)) {
    failures.push(`container build scope ${testCase.name}: expected ${JSON.stringify(testCase.expected)}, received ${JSON.stringify(actual)}`);
  }
}

const parsedInputs = dockerBuildInputs("COPY --from=build /app /app\nCOPY --chown=node:node packages/example ./packages/example\nCOPY package.json bun.lock ./");
if (JSON.stringify(parsedInputs) !== JSON.stringify(["packages/example", "package.json", "bun.lock"])) {
  failures.push("Docker COPY input parsing must exclude inter-stage copies and retain shared paths.");
}
for (const source of ['COPY ["src", "dest"]', "COPY $SOURCE .", "COPY packages/* ./packages"]) {
  let rejected = false;
  try { dockerBuildInputs(source); } catch { rejected = true; }
  if (!rejected) failures.push(`Unsupported COPY syntax must fail closed: ${source}`);
}

const devWorkflow = workflowSources.get("deploy-dev-coolify.yml");
if (!devWorkflow) failures.push("Coolify development deployment workflow is missing.");
else {
  if (!devWorkflow.includes("branches:\n      - main")) failures.push("Coolify deployment must be tied to main.");
  if (!devWorkflow.includes("runs-on: [self-hosted, Linux, X64, home]")) failures.push("Coolify deployment must run on the home runner that can reach its host.");
  if (!devWorkflow.includes("DEV_PUBLIC_WEB_URL") || !devWorkflow.includes("DEV_PUBLIC_API_URL")) failures.push("Coolify verification must use the configured public endpoint variables.");
  if (!devWorkflow.includes("wymedia.cloudflareaccess.com/cdn-cgi/access/login/")) failures.push("Endpoint verification must accept the configured Cloudflare Access login redirect.");
}
if ([...workflowSources.keys()].some(name => /deploy-production|verify-production-operations/i.test(name))) {
  failures.push("Retired Azure production workflow files must not remain in the workflows directory.");
}

if (failures.length > 0) {
  console.error("Workflow validation failed:\n" + failures.join("\n"));
  process.exit(1);
}

console.log("Workflow action pins, container build scope, and Coolify deployment rules are valid.");
