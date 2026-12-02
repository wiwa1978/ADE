import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { hashFile, parseFoundationManifest, type FoundationManifest } from "./foundation-manifest";

function safePath(root: string, path: string) {
  const parts = path.split("/");
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`Symlinks are not allowed in an upgrade: ${path}`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return current;
}
function contents(root: string, path: string) {
  const file = safePath(root, path);
  return existsSync(file) ? readFileSync(file) : undefined;
}
const hash = (data: Buffer | undefined) => data === undefined ? undefined : hashFile(data);
export type UpgradeChange = { path: string; action: "update" | "delete" | "preserve" | "conflict" | "migration"; reason: string };

export function planFoundationUpgrade(targetDirectory: string, releaseDirectory: string, allowDevelopment = false, resolvedPaths: readonly string[] = []) {
  const target = realpathSync(targetDirectory);
  const release = realpathSync(releaseDirectory);
  if (target === release || target.startsWith(`${release}/`) || release.startsWith(`${target}/`)) throw new Error("Application and release directories must be separate");
  const before = parseFoundationManifest(JSON.parse(contents(target, "foundation-source.json")!.toString()));
  const after = parseFoundationManifest(JSON.parse(contents(release, "foundation-source.json")!.toString()));
  if (after.dirty && !allowDevelopment) throw new Error("Use a clean committed foundation release; --allow-development is for local rehearsals only");
  if (before.contractVersion !== after.contractVersion) throw new Error("Foundation contract version changed; follow its migration guide");
  const compareVersion = (v: string) => v.split(".").map(Number);
  const oldVersion = compareVersion(before.version), newVersion = compareVersion(after.version);
  const firstDifference = newVersion.findIndex((value, index) => value !== oldVersion[index]);
  if (firstDifference >= 0 && newVersion[firstDifference]! < oldVersion[firstDifference]!) throw new Error("Refusing a foundation downgrade");
  if (before.version === after.version && before.commit !== after.commit && !allowDevelopment) throw new Error("Changed foundation code needs a new release version");
  const changes: UpgradeChange[] = [];
  const expected: Record<string, string | undefined> = {};
  for (const path of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
    const currentHash = hash(contents(target, path)); expected[path] = currentHash;
    const incoming = contents(release, path);
    if (hash(incoming) !== after.files[path]) throw new Error(`Release content does not match its manifest: ${path}`);
    if (before.files[path] === after.files[path]) continue;
    const owner = before.ownership[path] ?? after.ownership[path];
    if (before.ownership[path] && after.ownership[path] && owner !== after.ownership[path]) {
      changes.push({ path, action: "conflict", reason: "File ownership changed; review the boundary explicitly" });
    } else if (owner === "application") {
      const initialize = before.files[path] === undefined && currentHash === undefined && incoming !== undefined;
      changes.push({ path, action: initialize ? "update" : "preserve", reason: initialize ? "Initialize a new application extension with its default" : "Application-owned file" });
    } else if (owner === "migration") {
      changes.push({ path, action: "migration", reason: "Keep applied migrations; create an incremental migration for this SQL change" });
    } else if (currentHash === after.files[path]) {
      // A manually resolved conflict already matches the release.
      continue;
    } else if (currentHash !== before.files[path]) {
      changes.push({ path, action: resolvedPaths.includes(path) ? "preserve" : "conflict", reason: resolvedPaths.includes(path) ? "Caller reviewed the manual merge; keep the merged application file" : "The application and foundation both changed this file" });
    } else {
      changes.push({ path, action: incoming === undefined ? "delete" : "update", reason: "Platform file has no application modifications" });
    }
  }
  return { target, release, before, after, changes, expected, baselineHash: hash(contents(target, "foundation-source.json")) };
}

export function applyFoundationUpgrade(plan: ReturnType<typeof planFoundationUpgrade>, migrationsReviewed = false) {
  if (plan.changes.some(change => change.action === "conflict")) throw new Error("Resolve the listed file conflicts before applying the upgrade");
  if (!migrationsReviewed && plan.changes.some(change => change.action === "migration")) throw new Error("Prepare and review incremental migrations, then use --migrations-reviewed");
  if (hash(contents(plan.target, "foundation-source.json")) !== plan.baselineHash) throw new Error("The application baseline changed; create a fresh upgrade plan");
  const writes = plan.changes.filter(change => change.action === "update" || change.action === "delete");
  for (const [path, expected] of Object.entries(plan.expected)) {
    if (hash(contents(plan.target, path)) !== expected) throw new Error(`Application changed after planning: ${path}`);
  }
  for (const change of writes) {
    if (hash(contents(plan.release, change.path)) !== plan.after.files[change.path]) throw new Error(`Release changed after planning: ${change.path}`);
  }
  const backup = safePath(plan.target, `.foundation-upgrades/${crypto.randomUUID()}`);
  mkdirSync(backup, { recursive: true });
  const originals = new Map<string, Buffer | undefined>();
  for (const path of [...writes.map(change => change.path), "foundation-source.json"]) {
    const data = contents(plan.target, path); originals.set(path, data);
    if (data) { mkdirSync(dirname(join(backup, path)), { recursive: true }); writeFileSync(join(backup, path), data); }
  }
  writeFileSync(join(backup, "changes.json"), JSON.stringify(plan.changes, null, 2));
  const replace = (path: string, data: Buffer | undefined) => {
    const file = safePath(plan.target, path);
    if (data === undefined) { rmSync(file, { force: true }); return; }
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.foundation-${crypto.randomUUID()}`;
    writeFileSync(temporary, data); renameSync(temporary, file);
  };
  try {
    for (const change of writes) replace(change.path, contents(plan.release, change.path));
    // Migration files remain local; acknowledgment records adoption of the SQL
    // change through the derivative's incremental migration, never by replacing its lineage.
    const manifest: FoundationManifest = structuredClone(plan.after);
    replace("foundation-source.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
  } catch (error) {
    for (const [path, data] of originals) replace(path, data);
    throw error;
  }
  return { updated: writes.length, backup };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, release] = process.argv.slice(2);
  if (!target || !release) throw new Error("Usage: bun scripts/upgrade-foundation.ts <application> <release> [--apply] [--allow-development] [--migrations-reviewed] [--resolved=path]");
  const plan = planFoundationUpgrade(resolve(target), resolve(release), process.argv.includes("--allow-development"), process.argv.filter(arg => arg.startsWith("--resolved=")).map(arg => arg.slice("--resolved=".length)));
  console.log(JSON.stringify({ from: plan.before.version, to: plan.after.version, changes: plan.changes }, null, 2));
  if (process.argv.includes("--apply")) console.log(applyFoundationUpgrade(plan, process.argv.includes("--migrations-reviewed")));
}
