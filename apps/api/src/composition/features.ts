import type {
  CapabilityDefinition,
  FeatureDefinition,
  ModuleEndpointEntitlement,
} from "@platform/module-contracts";

export type CompiledFeatures = {
  capabilities: readonly CapabilityDefinition[];
  entitlements: readonly ModuleEndpointEntitlement[];
};

/**
 * The keys a feature is allowed to grant. Passing them in rather than importing the catalog keeps
 * this compiler product-agnostic, and keeps `config/billing` free to import the product seam.
 */
export type GrantableCatalog = {
  plans: readonly string[];
  products: readonly string[];
};

const endpointPattern = /^([A-Z]+) (\/\S*)$/;

/**
 * Narrows a captured verb to the wire method union by checking it, so adding or renaming a
 * method in the contract breaks this switch instead of silently mislabelling an entitlement.
 */
function toEndpointMethod(value: string): ModuleEndpointEntitlement["method"] | undefined {
  switch (value) {
    case "GET":
    case "POST":
    case "PUT":
    case "PATCH":
    case "DELETE":
      return value;
    default:
      return undefined;
  }
}

function validateAccess(feature: FeatureDefinition, catalog: GrantableCatalog) {
  const { free, plans, products, credits, deny } = feature.access;
  const paid = [plans, products, credits].filter((value) => value !== undefined);

  if (deny !== undefined) {
    if (!deny.trim() || free !== undefined || paid.length) throw new Error(`Feature ${feature.key} has an invalid denial rule`);
    return;
  }

  if (free !== undefined && paid.length > 0) {
    throw new Error(`Feature ${feature.key} is both free and paid; choose one`);
  }
  if (free === undefined && paid.length === 0) {
    throw new Error(`Feature ${feature.key} has no access rule; set free, plans, products, or credits`);
  }
  if (free !== undefined && free.trim().length === 0) {
    throw new Error(`Feature ${feature.key} is free without a stated reason`);
  }
  if (plans?.length === 0) throw new Error(`Feature ${feature.key} lists no plans`);
  if (products?.length === 0) throw new Error(`Feature ${feature.key} lists no products`);

  // A grant naming a plan or product the catalog does not sell can never be satisfied, so the
  // feature silently denies every caller. Renaming a plan key is the way this happens.
  for (const plan of plans ?? []) {
    if (!catalog.plans.includes(plan)) {
      throw new Error(`Feature ${feature.key} grants unknown plan ${plan}`);
    }
  }
  for (const product of products ?? []) {
    if (!catalog.products.includes(product)) {
      throw new Error(`Feature ${feature.key} grants unknown product ${product}`);
    }
  }
  if (credits !== undefined && (!Number.isInteger(credits) || credits < 0)) {
    throw new Error(`Feature ${feature.key} must charge a nonnegative whole number of credits`);
  }
}

/**
 * Derives the capability catalog and the per-endpoint entitlement manifest from one feature
 * list, so a product prices its behaviour in a single place instead of keeping a capability
 * definition and a route declaration in agreement by hand.
 */
export function compileFeatures(features: readonly FeatureDefinition[], catalog: GrantableCatalog): CompiledFeatures {
  const capabilities: CapabilityDefinition[] = [];
  const entitlements: ModuleEndpointEntitlement[] = [];
  const seenKeys = new Set<string>();
  const owners = new Map<string, string>();

  for (const feature of features) {
    if (seenKeys.has(feature.key)) throw new Error(`Duplicate feature key: ${feature.key}`);
    seenKeys.add(feature.key);
    validateAccess(feature, catalog);

    const { free, plans, products, credits } = feature.access;
    capabilities.push({
      key: feature.key,
      defaultAccess: free === undefined ? "denied" : "allowed",
      consumption: credits === undefined ? "none" : "credits",
      ...(credits === undefined ? {} : { creditCost: credits }),
      ...(plans || products
        ? { grants: { ...(plans ? { plans } : {}), ...(products ? { transactionProducts: products } : {}) } }
        : {}),
    });

    for (const endpoint of feature.endpoints) {
      const parsed = endpointPattern.exec(endpoint);
      const method = parsed ? toEndpointMethod(parsed[1]) : undefined;
      const path = parsed?.[2];
      if (method === undefined || path === undefined) {
        throw new Error(`Feature ${feature.key} declares a malformed endpoint: ${endpoint}`);
      }

      const owner = owners.get(endpoint);
      if (owner) {
        throw new Error(`Endpoint ${endpoint} is claimed by both ${owner} and ${feature.key}`);
      }
      owners.set(endpoint, feature.key);

      entitlements.push({
        method,
        path,
        policy: free === undefined ? { capability: feature.key } : { free },
      });
    }
  }

  return { capabilities, entitlements };
}
