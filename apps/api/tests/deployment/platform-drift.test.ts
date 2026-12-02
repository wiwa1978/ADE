import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareDependencies, comparePlatformFiles, declaredDependencyNames, formatPlatformDriftReport, globToRegExp, isAligned, parseResolvedVersions, type PlatformManifest } from "../../../../scripts/check-platform-drift";

const manifest: Pick<PlatformManifest, "productHooks" | "boilerplateOnly"> = {
  productHooks: ["apps/*/src/composition/**", "apps/web/src/app/[locale]/(frontend)/(landing)/**", "**/package.json"],
  boilerplateOnly: ["docs/reviews/**", "FOUNDATION.md"],
};

function compare(product: Record<string, string>, exceptions?: Record<string, string>) {
  return comparePlatformFiles({
    boilerplateCommit: "0123456789abcdef",
    boilerplate: new Map(Object.entries({
      "apps/api/src/app.ts": "a1",
      "apps/api/src/env.ts": "e1",
      "apps/api/src/composition/product-definition.ts": "c1",
      "apps/web/src/app/[locale]/(frontend)/(landing)/page.tsx": "l1",
      "apps/web/package.json": "p1",
      "packages/platform-db/drizzle/0001_init.sql": "m1",
      "docs/reviews/audit.md": "r1",
      "FOUNDATION.md": "f1",
    })),
    product: new Map(Object.entries(product)),
    manifest,
    exceptions: exceptions && { files: exceptions },
  });
}

describe("platform drift check", () => {
  it("matches globs literally apart from *, ** and ?", () => {
    expect(globToRegExp("apps/web/src/app/[locale]/(frontend)/(landing)/**").test("apps/web/src/app/[locale]/(frontend)/(landing)/page.tsx")).toBe(true);
    expect(globToRegExp("apps/web/src/app/[locale]/(frontend)/(landing)/**").test("apps/web/src/app/l/(frontend)/(landing)/page.tsx")).toBe(false);
    expect(globToRegExp("apps/*/src/composition/**").test("apps/api/src/composition/product.ts")).toBe(true);
    expect(globToRegExp("apps/*/src/composition/**").test("apps/api/nested/src/composition/product.ts")).toBe(false);
    expect(globToRegExp("**/package.json").test("package.json")).toBe(true);
    expect(globToRegExp("**/package.json").test("apps/web/package.json")).toBe(true);
    expect(globToRegExp("docs/backport-*.json").test("docs/backport-migrations.json")).toBe(true);
  });

  it("reports differing and missing platform files, but not hooks or boilerplate-only files", () => {
    const report = compare({
      "apps/api/src/app.ts": "a1",
      "apps/api/src/env.ts": "e2",
      "apps/api/src/composition/product-definition.ts": "c2",
      "apps/web/package.json": "p2",
    });
    expect(report.identical).toBe(1);
    expect(report.drifted).toEqual(["apps/api/src/env.ts"]);
    expect(report.missing).toEqual(["packages/platform-db/drizzle/0001_init.sql"]);
    expect(report.customizedHooks).toEqual(["apps/api/src/composition/product-definition.ts", "apps/web/package.json"]);
    expect(isAligned(report)).toBe(false);
  });

  it("accepts declared exceptions and flags the ones that are no longer needed", () => {
    const report = compare({
      "apps/api/src/app.ts": "a1",
      "apps/api/src/env.ts": "e2",
    }, {
      "apps/api/src/env.ts": "Product-specific default ports",
      "packages/platform-db/drizzle/**": "Own migration history",
      "apps/api/src/app.ts": "Was customized once",
    });
    expect(report.drifted).toEqual([]);
    expect(report.missing).toEqual([]);
    expect(report.excepted.map(entry => entry.path)).toEqual(["apps/api/src/env.ts", "packages/platform-db/drizzle/0001_init.sql"]);
    expect(report.staleExceptions).toEqual(["apps/api/src/app.ts"]);
    expect(isAligned(report)).toBe(false);
    expect(formatPlatformDriftReport(report)).toContain("Exceptions that match no differing file");
  });

  it("is aligned when every platform file matches", () => {
    const report = compare({ "apps/api/src/app.ts": "a1", "apps/api/src/env.ts": "e1", "packages/platform-db/drizzle/0001_init.sql": "m1" });
    expect(isAligned(report)).toBe(true);
    expect(formatPlatformDriftReport(report)).toContain("Aligned:");
  });

  it("keeps the boilerplate manifest valid", () => {
    const platform = JSON.parse(readFileSync(new URL("../../../../platform.json", import.meta.url), "utf8")) as PlatformManifest;
    expect(platform.boilerplate.repository).toMatch(/^https:\/\/github\.com\/.+\.git$/);
    for (const glob of [...platform.productHooks, ...platform.boilerplateOnly]) expect(() => globToRegExp(glob)).not.toThrow();
    const isHook = (path: string) => platform.productHooks.some(glob => globToRegExp(glob).test(path));
    expect(isHook("apps/api/src/app.ts")).toBe(false);
    // Platform logic that lives next to the product composition files stays platform-owned.
    expect(isHook("apps/api/src/composition/modules.ts")).toBe(false);
    expect(isHook("apps/api/src/composition/product-runtime.ts")).toBe(true);
    expect(isHook("apps/web/src/composition/product-shell.ts")).toBe(true);
  });
});

describe("dependency alignment", () => {
  const lock = `{
  "workspaces": {},
  "packages": {
    "better-auth": ["better-auth@1.7.22", "", { "dependencies": {} }, "sha512-x"],
    "@better-auth/core": ["@better-auth/core@1.7.22", "", {}, "sha512-y"],
    "@apps/web": ["@apps/web@workspace:apps/web"],
    "zod": ["zod@4.6.7", "", {}, "sha512-z"],
    "next-intl/use-intl": ["use-intl@4.15.0", "", {}, "sha512-n"],
  }
}`;

  it("reads the hoisted versions a bun.lock resolves, scoped packages included, nested entries excluded", () => {
    const resolved = parseResolvedVersions(lock);
    expect(resolved.get("better-auth")).toBe("1.7.22");
    expect(resolved.get("@better-auth/core")).toBe("1.7.22");
    expect(resolved.get("zod")).toBe("4.6.7");
    expect(resolved.has("next-intl/use-intl")).toBe(false);
  });

  it("collects declared dependency and override names, skipping workspace packages", () => {
    const names = declaredDependencyNames([
      JSON.stringify({ dependencies: { "better-auth": "1.7.22", "@platform/contracts": "workspace:*" }, overrides: { hono: "4.13.18" } }),
      JSON.stringify({ devDependencies: { vitest: "4.1.12", "@apps/api": "workspace:*" } }),
    ]);
    expect([...names].sort()).toEqual(["better-auth", "hono", "vitest"]);
  });

  it("reports dependencies that resolve differently, honours exceptions and flags stale ones", () => {
    const declared = new Set(["better-auth", "zod", "vite", "hono"]);
    const boilerplate = new Map([["better-auth", "1.7.22"], ["zod", "4.6.7"], ["vite", "7.3.7"], ["hono", "4.13.18"]]);
    const product = new Map([["better-auth", "1.7.21"], ["zod", "4.6.7"], ["vite", "8.3.5"], ["extra-only-here", "1.0.0"]]);
    const report = compareDependencies({ declared, boilerplate, product, exceptions: { vite: "WattsInsight builds on Vite 8", zod: "no longer needed" } });
    expect(report.checked).toBe(3);
    expect(report.differing).toEqual([{ name: "better-auth", boilerplate: "1.7.22", product: "1.7.21" }]);
    expect(report.excepted.map(item => item.name)).toEqual(["vite"]);
    expect(report.staleExceptions).toEqual(["zod"]);
  });

  it("is not aligned while a dependency differs, and aligned once it matches or is declared", () => {
    const files = { boilerplateCommit: "0123456789abcdef", boilerplate: new Map([["a.ts", "1"]]), product: new Map([["a.ts", "1"]]), manifest: { productHooks: [], boilerplateOnly: [] } };
    const report = comparePlatformFiles(files);
    report.dependencies = compareDependencies({ declared: new Set(["zod"]), boilerplate: new Map([["zod", "4.6.7"]]), product: new Map([["zod", "4.6.6"]]) });
    expect(isAligned(report)).toBe(false);
    expect(formatPlatformDriftReport(report)).toContain("zod: boilerplate 4.6.7, here 4.6.6");
    report.dependencies = compareDependencies({ declared: new Set(["zod"]), boilerplate: new Map([["zod", "4.6.7"]]), product: new Map([["zod", "4.6.7"]]) });
    expect(isAligned(report)).toBe(true);
  });
});
