import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(path) ? [path] : [];
  });
}

describe("boilerplate backport boundaries", () => {
  it("keeps already-applied SQL and snapshots byte-for-byte intact", () => {
    const original = JSON.parse(readFileSync(join(root, "docs/backport-original-migrations.json"), "utf8")) as Record<string, string>;
    for (const [path, hash] of Object.entries(original)) {
      if (path.endsWith("_journal.json")) continue; // New migrations append to this journal.
      expect(createHash("sha256").update(readFileSync(join(root, path))).digest("hex"), path).toBe(hash);
    }
  });
  it("does not import the originating product into executable source", () => {
    for (const directory of ["apps/api/src", "apps/web/src", "apps/admin/src", "packages"]) {
      for (const path of sources(join(root, directory))) {
        expect(readFileSync(path, "utf8"), path).not.toMatch(/["']@wattsinsight\//);
      }
    }
  });
  it("does not copy the originating product's tables into the migration lineage", () => {
    for (const file of readdirSync(join(root, "packages/platform-db/drizzle"))) {
      if (file.endsWith(".sql")) expect(readFileSync(join(root, "packages/platform-db/drizzle", file), "utf8"), file).not.toMatch(/\bwi_[a-z_]+\b/);
    }
  });
});
