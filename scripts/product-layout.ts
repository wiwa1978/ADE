/**
 * Where the installed product lives in this repository. A product hook: products replace these
 * lists, and the platform scripts (architecture boundaries, deploy scope, browser test fixtures)
 * read them instead of naming a product.
 */

/** Product packages under `packages/`. Platform code must not import them. */
export const productPackages = [
  "product-api-client",
  "product-contracts",
  "product-core",
  "product-db",
  "product-server",
] as const;

/** npm scopes the product's packages publish under, e.g. "@product". */
export const productImportScopes = ["@product"] as const;

/** Extra apps under `apps/` that the browser system tests need next to api, web and admin. */
export const productApps: readonly string[] = [];

/** The product's own drizzle migration folders, applied by `bun run db:migrate` after the platform's. */
export const productMigrationLineages: readonly string[] = [];

/** Extra source folders the architecture check scans, e.g. a mobile app's `apps/mobile/src`. */
export const productSourceRoots: readonly string[] = [];

/** Extra files that change how a release runs; a change to any of them redeploys every app. */
export const productReleasePolicyFiles: readonly string[] = [];

/** Extra paths (regular expressions) that change the database schema and so run migrations. */
export const productMigrationInputs: readonly RegExp[] = [];

/**
 * Platform migrations up to and including this prefix (e.g. "0052") predate a product's own
 * migration lineage and may still carry product DDL. Later platform migrations must not. Null when
 * the product never wrote product tables into the platform lineage.
 */
export const productLegacyPlatformMigrationsThrough: string | null = null;
