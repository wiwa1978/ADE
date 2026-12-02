/**
 * Import-direction rules that keep the platform boilerplate independently upgradable.
 *
 * The rule table is exported separately from the filesystem walk so it can be exercised
 * directly by tests. A boundary checker that silently stops matching is worse than no
 * checker at all, so every rule below is covered by a positive and a negative case in
 * `apps/api/tests/architecture/boundaries.test.ts`.
 */

import { productImportScopes, productPackages } from "./product-layout";

const staticImportPattern = /(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["']([^"']+)["']/g;
const dynamicImportPattern = /(?:\bimport|\brequire)\s*\(\s*["']([^"']+)["']\s*\)/g;

export { productPackages };

const platformPackagePattern = new RegExp(`^packages/(?!(?:${productPackages.join("|")})/)[^/]+/`);
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const productSpecifierPattern = new RegExp(
  `^(?:${productImportScopes.map(escapeRegExp).join("|")})\\/|(?:^|\\/)(?:${productPackages.map(escapeRegExp).join("|")})(?:$|\\/)`,
);
const productFeaturePattern = /(?:^|\/)features\//;
const platformFrontendPattern = /^apps\/(?:web|admin)\/src\/(app|components\/layout|config|lib|hooks|i18n)\//;
const platformApiRuntimePattern = /^apps\/api\/src\/(modules|routes|middleware|maintenance)\//;

export type ImportReference = {
  specifier: string;
  statement: string;
  dynamic: boolean;
};

export type BoundaryViolation = {
  file: string;
  specifier: string;
  reason: string;
};

export function* importReferences(source: string): Generator<ImportReference> {
  for (const match of source.matchAll(staticImportPattern)) {
    yield { specifier: match[1]!, statement: match[0], dynamic: false };
  }
  for (const match of source.matchAll(dynamicImportPattern)) {
    yield { specifier: match[1]!, statement: match[0], dynamic: true };
  }
}

type Rule = {
  id: string;
  reason: string;
  applies(repositoryPath: string): boolean;
  violated(reference: ImportReference): boolean;
};

export const boundaryRules: readonly Rule[] = [
  {
    id: "packages-cannot-import-apps",
    reason: "shared packages cannot depend on application code",
    applies: (path) => path.startsWith("packages/"),
    violated: ({ specifier }) => specifier.startsWith("apps/") || specifier.includes("/apps/"),
  },
  {
    id: "platform-packages-cannot-import-product",
    reason: "platform packages cannot depend on product packages",
    applies: (path) => platformPackagePattern.test(path),
    violated: ({ specifier }) => productSpecifierPattern.test(specifier),
  },
  {
    id: "platform-api-runtime-cannot-import-product",
    reason: "platform runtime code cannot depend on product implementations",
    applies: (path) => platformApiRuntimePattern.test(path),
    violated: ({ specifier }) => specifier.includes("/product/")
      || specifier.includes("composition/product")
      || productSpecifierPattern.test(specifier),
  },
  {
    id: "bootstrap-cannot-import-product",
    reason: "platform bootstrap must receive product contributions through its product definition",
    applies: (path) => path === "apps/api/src/bootstrap.ts",
    violated: ({ specifier }) => productSpecifierPattern.test(specifier),
  },
  {
    id: "platform-frontend-cannot-import-product",
    reason: "platform frontend code must consume product contributions instead of product implementations",
    applies: (path) => platformFrontendPattern.test(path),
    violated: ({ specifier }) => productFeaturePattern.test(specifier) || productSpecifierPattern.test(specifier),
  },
  {
    id: "routes-take-only-types-from-bootstrap",
    reason: "routes may only take types from bootstrap; services must arrive through their factory arguments",
    applies: (path) => /^apps\/api\/src\/routes\//.test(path),
    violated: ({ specifier, statement, dynamic }) => /(?:^|\/)bootstrap$/.test(specifier)
      && !(!dynamic && /^\s*import\s+type\b/.test(statement)),
  },
];

export function findViolations(repositoryPath: string, source: string): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  for (const reference of importReferences(source)) {
    for (const rule of boundaryRules) {
      if (rule.applies(repositoryPath) && rule.violated(reference)) {
        violations.push({ file: repositoryPath, specifier: reference.specifier, reason: rule.reason });
      }
    }
  }
  return violations;
}
