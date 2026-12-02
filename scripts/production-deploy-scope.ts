import { readFileSync } from "node:fs";
import { productMigrationInputs, productMigrationLineages, productReleasePolicyFiles } from "./product-layout";

export type ProductionDeploymentScope = {
  deployApi: boolean;
  deployWeb: boolean;
  deployAdmin: boolean;
  runMigrations: boolean;
  configureAlerts: boolean;
  anyDeploy: boolean;
};
type App = "api" | "web" | "admin";
const apps: readonly App[] = ["api", "web", "admin"];

/** Derive build inputs from the actual image definition, including shared packages.
 * Unsupported COPY syntax fails validation rather than silently missing an input.
 */
export function dockerBuildInputs(source: string): string[] {
  const inputs: string[] = [];
  for (const line of source.split("\n")) {
    if (!/^\s*COPY\s/i.test(line)) continue;
    if (/--from[=\s]/.test(line)) continue;
    const words = line.trim().split(/\s+/).slice(1).filter(word => !word.startsWith("--"));
    if (words.length < 2 || words.some(word => !/^[a-zA-Z0-9._/-]+$/.test(word) || word.startsWith("/") || word.split("/").includes(".."))) {
      throw new Error(`Unsupported Docker COPY instruction in deployment scope: ${line}`);
    }
    inputs.push(...words.slice(0, -1).map(path => path.replace(/^\.\//, "").replace(/\/$/, "")));
  }
  if (!inputs.length) throw new Error("Docker image has no local build inputs");
  return inputs;
}
const buildInputs = Object.fromEntries(apps.map(app => [app, dockerBuildInputs(readFileSync(new URL(`../apps/${app}/Dockerfile`, import.meta.url), "utf8"))])) as Record<App, string[]>;
const releasePolicy = new Set([
  ".dockerignore", "tsconfig.base.json",
  ".github/workflows/deploy-production.yml", ".github/scripts/update-container-app.sh",
  "scripts/production-deploy-scope.ts", "scripts/last-production-release.ts",
  ...productReleasePolicyFiles,
]);
// Every drizzle config that `bun run db:migrate` applies, and each schema package's migrations.
const migrationPackages = ["packages/platform-db", ...productMigrationLineages.map(lineage => lineage.replace(/\/drizzle\/?$/, ""))];
const migrationPath = new RegExp(`^(drizzle\\.config(?:\\.[a-z]+)?\\.ts$|scripts\\/(?:drizzle-database-url|migrate-job-queue)\\.ts$|(?:${migrationPackages.map(path => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\/(drizzle|src\\/schema)\\/)`);
// These are explicitly excluded by .dockerignore, even underneath copied source trees.
const ignoredBuildInput = /(^|\/)(tests|node_modules|coverage|test-results|playwright-report)(\/|$)|\.(test|spec)\.[^/]+$/;

export function productionDeploymentScope(paths: readonly string[]): ProductionDeploymentScope {
  const changed = paths.map(path => path.trim().replaceAll("\\", "/")).filter(Boolean);
  const full = changed.some(path => releasePolicy.has(path));
  const affected = (app: App) => full || changed.some(path => !ignoredBuildInput.test(path) && (
    path === `apps/${app}/Dockerfile` || buildInputs[app].some(input => input === "." || path === input || path.startsWith(`${input}/`))
  ));
  const deployApi = affected("api") || changed.includes("scripts/configure-job-worker.ts");
  const deployWeb = affected("web");
  const deployAdmin = affected("admin");
  // Diffing from the last successful release retains unapplied migrations across
  // failed CI runs. An uncertain/partially failed release uses the full tree.
  const runMigrations = full || changed.some(path => migrationPath.test(path) || productMigrationInputs.some(pattern => pattern.test(path)) || path === "package.json" || path === "bun.lock" || path.startsWith("patches/"));
  const configureAlerts = full || changed.includes("infra/operational-alerts.bicep");
  return { deployApi, deployWeb, deployAdmin, runMigrations, configureAlerts,
    anyDeploy: deployApi || deployWeb || deployAdmin || runMigrations || configureAlerts };
}

export function serializeProductionDeploymentScope(scope: ProductionDeploymentScope) {
  return [
    `deploy_api=${scope.deployApi}`, `deploy_web=${scope.deployWeb}`, `deploy_admin=${scope.deployAdmin}`,
    `run_migrations=${scope.runMigrations}`, `configure_alerts=${scope.configureAlerts}`, `any_deploy=${scope.anyDeploy}`,
  ].join("\n") + "\n";
}

if (import.meta.main) {
  process.stdout.write(serializeProductionDeploymentScope(productionDeploymentScope(readFileSync(0, "utf8").split(/\r?\n/))));
}
