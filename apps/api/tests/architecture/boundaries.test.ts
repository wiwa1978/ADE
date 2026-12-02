/**
 * Regression cover for the repository's import-direction rules.
 *
 * Lives in the API suite because that is the wired node-environment test runner closest
 * to the rules' subject matter; the module under test is repository tooling in `scripts/`.
 * Each rule needs a positive and a negative case: the defect this guards against is a rule
 * that quietly stops matching anything and reports a clean build forever.
 */
import { describe, expect, it } from "vitest";

import { boundaryRules, findViolations, importReferences } from "../../../../scripts/architecture-rules";
import { productImportScopes, productPackages } from "../../../../scripts/product-layout";

// The installed product's own package scope and server package, so these rules are exercised
// against the product that is actually installed rather than the boilerplate's placeholder.
const productScope = productImportScopes[0];
const productServerPackage = productPackages.find(name => name.endsWith("-server")) ?? productPackages[0];

function reasons(path: string, source: string) {
  return findViolations(path, source).map((violation) => violation.reason);
}

describe("architecture boundary rules", () => {
  it("extracts static, type-only, export-from, dynamic, and require specifiers", () => {
    const source = [
      `import { a } from "one";`,
      `import type { B } from "two";`,
      `export { c } from "three";`,
      `const d = await import("four");`,
      `const e = require("five");`,
    ].join("\n");
    expect([...importReferences(source)].map((reference) => reference.specifier).sort())
      .toEqual(["five", "four", "one", "three", "two"]);
  });

  it("flags a shared package importing application code", () => {
    expect(reasons("packages/platform-db/src/schema.ts", `import { x } from "../../../apps/api/src/env";`))
      .toContain("shared packages cannot depend on application code");
    expect(reasons("packages/platform-db/src/schema.ts", `import { x } from "./helpers";`)).toEqual([]);
  });

  it("flags a platform package importing a product package", () => {
    expect(reasons("packages/contracts/src/wire/common/envelope.ts", `import { x } from "${productScope}/contracts";`))
      .toContain("platform packages cannot depend on product packages");
    expect(reasons("packages/contracts/src/wire/common/envelope.ts", `import { x } from "@platform/platform-db";`))
      .toEqual([]);
  });

  it("allows a product package to import platform packages and its own siblings", () => {
    expect(reasons(`packages/${productServerPackage}/src/module.ts`, `import { x } from "@platform/module-contracts";`))
      .toEqual([]);
    expect(reasons(`packages/${productServerPackage}/src/module.ts`, `import { x } from "${productScope}/db";`))
      .toEqual([]);
  });

  it("flags platform API runtime code importing product implementations", () => {
    expect(reasons("apps/api/src/modules/storage/product-blob-adapter.ts", `import { x } from "${productScope}/server";`))
      .toContain("platform runtime code cannot depend on product implementations");
    expect(reasons("apps/api/src/maintenance/backfill.ts", `import { x } from "../product/thing";`))
      .toContain("platform runtime code cannot depend on product implementations");
    expect(reasons("apps/api/src/modules/billing/service.ts", `import { x } from "@platform/payments-core";`))
      .toEqual([]);
  });

  it("leaves the composition seam free to reach both sides", () => {
    expect(reasons("apps/api/src/composition/product.ts", `import { x } from "../modules/billing/capability-service";`))
      .toEqual([]);
    expect(reasons("apps/api/src/composition/product.ts", `import { x } from "${productScope}/server";`))
      .toEqual([]);
  });

  it("flags bootstrap importing a product package", () => {
    expect(reasons("apps/api/src/bootstrap.ts", `import { wiSchema } from "${productScope}/db";`))
      .toContain("platform bootstrap must receive product contributions through its product definition");
    expect(reasons("apps/api/src/bootstrap.ts", `import { productDefinition } from "./composition/product-definition";`))
      .toEqual([]);
  });

  it("flags platform frontend code importing product features or packages", () => {
    expect(reasons("apps/admin/src/app/[locale]/admin/alerts/page.tsx", `import { X } from "@/features/alerts/Manager";`))
      .toContain("platform frontend code must consume product contributions instead of product implementations");
    expect(reasons("apps/admin/src/config/backend-navbar-admin.tsx", `import { x } from "${productScope}/contracts";`))
      .toContain("platform frontend code must consume product contributions instead of product implementations");
    expect(reasons("apps/admin/src/config/backend-navbar-admin.tsx", `import { x } from "@/composition/product";`))
      .toEqual([]);
  });

  it("lets composition and feature code own the product imports the platform may not have", () => {
    expect(reasons("apps/admin/src/composition/product-routes.ts", `import { X } from "@/features/alerts/AdminAlertsPage";`))
      .toEqual([]);
    expect(reasons("apps/admin/src/features/alerts/AdminAlertsPage.tsx", `import { x } from "${productScope}/contracts";`))
      .toEqual([]);
  });

  it("permits type-only bootstrap imports in routes and rejects value imports", () => {
    const reason = "routes may only take types from bootstrap; services must arrive through their factory arguments";
    expect(reasons("apps/api/src/routes/payments.ts", `import type { PlatformServices } from "../bootstrap";`))
      .toEqual([]);
    expect(reasons("apps/api/src/routes/payments.ts", `import { services } from "../bootstrap";`)).toContain(reason);
    expect(reasons("apps/api/src/routes/payments.ts", `const s = await import("../bootstrap");`)).toContain(reason);
  });

  it("catches a product import written as a dynamic import", () => {
    expect(reasons("apps/api/src/bootstrap.ts", `const m = await import("${productScope}/db");`))
      .toContain("platform bootstrap must receive product contributions through its product definition");
  });

  it("keeps every rule reachable", () => {
    const cases: Array<[string, string]> = [
      ["packages/platform-db/src/schema.ts", `import { x } from "../../../apps/api/src/env";`],
      ["packages/contracts/src/index.ts", `import { x } from "${productScope}/contracts";`],
      ["apps/api/src/modules/storage/telemetry.ts", `import { x } from "${productScope}/server";`],
      ["apps/api/src/bootstrap.ts", `import { x } from "${productScope}/db";`],
      ["apps/admin/src/config/navbar.tsx", `import { x } from "${productScope}/contracts";`],
      ["apps/api/src/routes/payments.ts", `import { x } from "../bootstrap";`],
    ];
    const matched = new Set(cases.flatMap(([path, source]) => reasons(path, source)));
    expect([...matched].sort()).toEqual([...new Set(boundaryRules.map((rule) => rule.reason))].sort());
  });
});
