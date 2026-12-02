import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";

import { findViolations } from "./architecture-rules";
import { productLegacyPlatformMigrationsThrough, productMigrationLineages, productSourceRoots } from "./product-layout";

const root = join(import.meta.dir, "..");
const sourceRoots = ["apps/api/src", "apps/web/src", "apps/admin/src", ...productSourceRoots, "packages"];
const sourceExtensions = new Set([".ts", ".tsx", ".mts", ".mjs"]);

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
      return sourceFiles(path);
    }
    return sourceExtensions.has(extname(entry.name)) ? [path] : [];
  }));
  return nested.flat();
}

const violations: string[] = [];

for (const sourceRoot of sourceRoots) {
  for (const file of await sourceFiles(join(root, sourceRoot))) {
    const repositoryPath = relative(root, file).replaceAll("\\", "/");
    const source = await readFile(file, "utf8");
    for (const violation of findViolations(repositoryPath, source)) {
      violations.push(`${violation.file} imports ${violation.specifier}: ${violation.reason}`);
    }
  }
}

// Platform migrations must never introduce domain tables. A product whose early platform
// migrations predate its own lineage declares where that history ends in product-layout.ts.
const platformMigrations = await readdir(join(root, "packages/platform-db/drizzle")).catch(() => []);

for (const name of platformMigrations.filter((entry) => entry.endsWith(".sql")).sort()) {
  if (productLegacyPlatformMigrationsThrough && name.slice(0, productLegacyPlatformMigrationsThrough.length) <= productLegacyPlatformMigrationsThrough) continue;

  const sql = await readFile(join(root, "packages/platform-db/drizzle", name), "utf8");
  if (sql.includes('"wi_')) {
    violations.push(`packages/platform-db/drizzle/${name} contains wi_ DDL: product tables belong in an application-owned migration lineage`);
  }
}

// `drizzle-kit migrate` applies a migration only when its journal `when` is newer than the last
// one already applied. Several historical entries are dated ahead of real time, so a migration
// generated today can land with an older `when` and be skipped in silence on every database that
// is already up to date.
for (const lineage of ["packages/platform-db/drizzle", ...productMigrationLineages]) {
  const journal = JSON.parse(await readFile(join(root, lineage, "meta/_journal.json"), "utf8")) as {
    entries: Array<{ tag: string; when: number }>;
  };

  for (const [index, entry] of journal.entries.entries()) {
    const previous = journal.entries[index - 1];
    if (previous && entry.when <= previous.when) {
      violations.push(`${lineage}/meta/_journal.json: ${entry.tag} is dated at or before ${previous.tag}, so drizzle-kit will skip it`);
    }
  }
}

if (violations.length > 0) {
  console.error("Architecture boundary violations:\n" + violations.map((violation) => `- ${violation}`).join("\n"));
  process.exit(1);
}

console.log("Architecture boundaries valid");
