import { readFileSync } from "node:fs";

export type ContainerBuildScope = {
  buildApi: boolean;
  buildWeb: boolean;
  buildAdmin: boolean;
};

type App = "api" | "web" | "admin";
const apps: readonly App[] = ["api", "web", "admin"];

/** Derive container build inputs from each Dockerfile, including shared packages. */
export function dockerBuildInputs(source: string): string[] {
  const inputs: string[] = [];
  for (const line of source.split("\n")) {
    if (!/^\s*COPY\s/i.test(line) || /--from[=\s]/.test(line)) continue;
    const words = line.trim().split(/\s+/).slice(1).filter(word => !word.startsWith("--"));
    if (words.length < 2 || words.some(word => !/^[a-zA-Z0-9._/-]+$/.test(word) || word.startsWith("/") || word.split("/").includes(".."))) {
      throw new Error(`Unsupported Docker COPY instruction in build scope: ${line}`);
    }
    inputs.push(...words.slice(0, -1).map(path => path.replace(/^\.\//, "").replace(/\/$/, "")));
  }
  if (!inputs.length) throw new Error("Docker image has no local build inputs");
  return inputs;
}

const buildInputs = Object.fromEntries(apps.map(app => [
  app,
  dockerBuildInputs(readFileSync(new URL(`../apps/${app}/Dockerfile`, import.meta.url), "utf8")),
])) as Record<App, string[]>;
const globalInputs = new Set([".dockerignore", "tsconfig.base.json", "package.json", "bun.lock"]);
const ignoredBuildInput = /(^|\/)(tests|node_modules|coverage|test-results|playwright-report)(\/|$)|\.(test|spec)\.[^/]+$/;

export function containerBuildScope(paths: readonly string[]): ContainerBuildScope {
  const changed = paths.map(path => path.trim().replaceAll("\\", "/")).filter(Boolean);
  const affectsAll = changed.some(path => globalInputs.has(path));
  const affected = (app: App) => affectsAll || changed.some(path => !ignoredBuildInput.test(path) && (
    path === `apps/${app}/Dockerfile` || buildInputs[app].some(input => input === "." || path === input || path.startsWith(`${input}/`))
  ));
  return { buildApi: affected("api"), buildWeb: affected("web"), buildAdmin: affected("admin") };
}

export function serializeContainerBuildScope(scope: ContainerBuildScope) {
  return [`build_api=${scope.buildApi}`, `build_web=${scope.buildWeb}`, `build_admin=${scope.buildAdmin}`].join("\n") + "\n";
}

if (import.meta.main) {
  const changedPaths = readFileSync(0, "utf8").split(/\r?\n/);
  process.stdout.write(serializeContainerBuildScope(containerBuildScope(changedPaths)));
}
