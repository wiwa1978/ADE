import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

/** Which boilerplate files a product keeps identical. See platform.json for the rules. */
export type PlatformManifest = {
  boilerplate: { repository: string; ref: string };
  productHooks: string[];
  boilerplateOnly: string[];
};
/** A product's deliberate differences from the boilerplate: glob -> reason. */
export type PlatformExceptions = {
  files: Record<string, string>;
  /** Dependencies a product deliberately resolves to another version than the boilerplate: package -> reason. */
  dependencies?: Record<string, string>;
};

export type DependencyDifference = { name: string; boilerplate: string; product: string };
export type DependencyReport = {
  checked: number;
  differing: DependencyDifference[];
  excepted: Array<DependencyDifference & { reason: string }>;
  staleExceptions: string[];
};

export type PlatformDriftReport = {
  boilerplateCommit: string;
  identical: number;
  drifted: string[];
  missing: string[];
  customizedHooks: string[];
  excepted: Array<{ path: string; pattern: string; reason: string }>;
  staleExceptions: string[];
  dependencies?: DependencyReport;
};

/** Top-level (hoisted) package versions that a bun.lock resolves, e.g. "better-auth" -> "1.7.22". */
export function parseResolvedVersions(lock: string): Map<string, string> {
  const resolved = new Map<string, string>();
  for (const match of lock.matchAll(/^    "((?:@[^/"]+\/)?[^"/@][^"]*)": \["\1@([^"]+)"/gm)) resolved.set(match[1], match[2]);
  return resolved;
}

/** Names of the dependencies and overrides a set of package.json files declare (workspace packages excluded). */
export function declaredDependencyNames(manifests: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const source of manifests) {
    const manifest = JSON.parse(source) as Record<string, Record<string, unknown> | undefined>;
    for (const section of ["dependencies", "devDependencies", "optionalDependencies", "overrides"]) {
      for (const [name, version] of Object.entries(manifest[section] ?? {})) {
        if (typeof version !== "string" || /^(workspace|file|link):/.test(version) || name.startsWith("@platform/") || name.startsWith("@apps/")) continue;
        names.add(name);
      }
    }
  }
  return names;
}

/** Compare what the product's lockfile resolves with the boilerplate's, for every dependency the boilerplate declares. */
export function compareDependencies(input: {
  declared: ReadonlySet<string>;
  boilerplate: ReadonlyMap<string, string>;
  product: ReadonlyMap<string, string>;
  exceptions?: Record<string, string>;
}): DependencyReport {
  const exceptions = input.exceptions ?? {};
  const report: DependencyReport = { checked: 0, differing: [], excepted: [], staleExceptions: [] };
  const used = new Set<string>();
  for (const name of [...input.declared].sort()) {
    const boilerplate = input.boilerplate.get(name);
    const product = input.product.get(name);
    if (boilerplate === undefined || product === undefined) continue;
    report.checked += 1;
    if (boilerplate === product) continue;
    const difference = { name, boilerplate, product };
    if (name in exceptions) { used.add(name); report.excepted.push({ ...difference, reason: exceptions[name] }); }
    else report.differing.push(difference);
  }
  report.staleExceptions = Object.keys(exceptions).filter(name => !used.has(name));
  return report;
}

/** Glob to RegExp. Only `**`, `*` and `?` are special, so paths such as `[locale]` and `(backend)` match literally. */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function matcher(globs: readonly string[]) {
  const patterns = globs.map(globToRegExp);
  return (path: string) => patterns.some(pattern => pattern.test(path));
}

/** Compare a product's files (path -> blob id, absent when missing) with the boilerplate's. */
export function comparePlatformFiles(input: {
  boilerplateCommit: string;
  boilerplate: ReadonlyMap<string, string>;
  product: ReadonlyMap<string, string>;
  manifest: Pick<PlatformManifest, "productHooks" | "boilerplateOnly">;
  exceptions?: PlatformExceptions;
}): PlatformDriftReport {
  const isHook = matcher(input.manifest.productHooks);
  const isBoilerplateOnly = matcher(input.manifest.boilerplateOnly);
  const exceptionPatterns = Object.entries(input.exceptions?.files ?? {}).map(([pattern, reason]) => ({ pattern, reason, regexp: globToRegExp(pattern) }));
  const usedExceptions = new Set<string>();
  const report: PlatformDriftReport = {
    boilerplateCommit: input.boilerplateCommit, identical: 0, drifted: [], missing: [], customizedHooks: [], excepted: [], staleExceptions: [],
  };

  for (const [path, blob] of [...input.boilerplate].sort(([a], [b]) => a.localeCompare(b))) {
    if (isBoilerplateOnly(path)) continue;
    const productBlob = input.product.get(path);
    if (productBlob === blob) { report.identical += 1; continue; }
    if (isHook(path)) { if (productBlob !== undefined) report.customizedHooks.push(path); continue; }
    const exception = exceptionPatterns.find(candidate => candidate.regexp.test(path));
    if (exception) {
      usedExceptions.add(exception.pattern);
      report.excepted.push({ path, pattern: exception.pattern, reason: exception.reason });
    } else if (productBlob === undefined) report.missing.push(path);
    else report.drifted.push(path);
  }
  report.staleExceptions = exceptionPatterns.map(candidate => candidate.pattern).filter(pattern => !usedExceptions.has(pattern));
  return report;
}

export function isAligned(report: PlatformDriftReport) {
  const dependencies = report.dependencies;
  return !report.drifted.length && !report.missing.length && !report.staleExceptions.length
    && !dependencies?.differing.length && !dependencies?.staleExceptions.length;
}

export function formatPlatformDriftReport(report: PlatformDriftReport) {
  const lines = [
    `Platform alignment with boilerplate ${report.boilerplateCommit.slice(0, 7)}:`,
    `  ${report.identical} platform files identical`,
    `  ${report.drifted.length} differ, ${report.missing.length} missing`,
    `  ${report.excepted.length} differ as declared in platform-exceptions.json, ${report.staleExceptions.length} exceptions no longer needed`,
    `  ${report.customizedHooks.length} product hooks customized`,
  ];
  const section = (title: string, items: readonly string[]) => {
    if (items.length) lines.push("", `${title}:`, ...items.map(item => `  ${item}`));
  };
  section("Platform files that differ from the boilerplate", report.drifted);
  section("Platform files missing from this product", report.missing);
  section("Exceptions that match no differing file (remove them)", report.staleExceptions);
  if (report.dependencies) {
    const dependencies = report.dependencies;
    lines.push("", `Dependencies: ${dependencies.checked} compared, ${dependencies.differing.length} resolve differently, ${dependencies.excepted.length} declared exceptions`);
    section("Dependencies that resolve differently from the boilerplate", dependencies.differing.map(item => `${item.name}: boilerplate ${item.boilerplate}, here ${item.product}`));
    section("Dependency exceptions that match no difference (remove them)", dependencies.staleExceptions);
  }
  lines.push("", isAligned(report)
    ? "Aligned: every platform file matches the boilerplate or is a declared exception."
    : "Not aligned: take the boilerplate version (or update the dependency), move the change into the boilerplate, or declare it in platform-exceptions.json with a reason.");
  return lines.join("\n");
}

function git(args: string[], input?: string) {
  return execFileSync("git", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
}

function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as T : undefined;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const local = readJson<PlatformManifest>("platform.json");
  const repository = option("--boilerplate") ?? local?.boilerplate.repository;
  const ref = option("--ref") ?? local?.boilerplate.ref ?? "main";
  if (!repository) throw new Error("No boilerplate repository: pass --boilerplate <url or path>.");

  git(["fetch", "--quiet", "--no-tags", "--depth=1", repository, ref]);
  const boilerplateCommit = git(["rev-parse", "FETCH_HEAD"]).trim();
  const files = git(["ls-tree", "--name-only", boilerplateCommit, "platform.json"]).trim();
  if (!files) throw new Error(`The boilerplate at ${repository} (${ref}) has no platform.json, so it does not say which files it owns.`);
  const manifest = JSON.parse(git(["show", `${boilerplateCommit}:platform.json`])) as PlatformManifest;
  const boilerplate = new Map<string, string>();
  for (const line of git(["ls-tree", "-r", "-z", boilerplateCommit]).split("\0").filter(Boolean)) {
    const [meta, path] = line.split("\t");
    const [, type, blob] = meta.split(" ");
    if (type === "blob") boilerplate.set(path, blob);
  }

  // Compare the working tree, so uncommitted changes count too.
  const present = [...boilerplate.keys()].filter(path => existsSync(path));
  const hashes = present.length ? git(["hash-object", "--stdin-paths"], present.join("\n") + "\n").trim().split("\n") : [];
  const product = new Map(present.map((path, index) => [path, hashes[index]]));

  const exceptions = readJson<PlatformExceptions>("platform-exceptions.json");
  const report = comparePlatformFiles({ boilerplateCommit, boilerplate, product, manifest, exceptions });

  // Dependencies: compare what the lockfiles resolve for every dependency the boilerplate declares.
  const boilerplateLock = boilerplate.has("bun.lock") ? git(["show", `${boilerplateCommit}:bun.lock`]) : undefined;
  if (boilerplateLock && existsSync("bun.lock")) {
    const manifests = [...boilerplate.keys()]
      .filter(path => /(^|\/)package\.json$/.test(path) && !path.includes("node_modules/"))
      .map(path => git(["show", `${boilerplateCommit}:${path}`]));
    report.dependencies = compareDependencies({
      declared: declaredDependencyNames(manifests),
      boilerplate: parseResolvedVersions(boilerplateLock),
      product: parseResolvedVersions(readFileSync("bun.lock", "utf8")),
      exceptions: exceptions?.dependencies,
    });
  }
  process.stdout.write(args.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : `${formatPlatformDriftReport(report)}\n`);
  if (args.includes("--strict") && !isAligned(report)) process.exit(1);
}
