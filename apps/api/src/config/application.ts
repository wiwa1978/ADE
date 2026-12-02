export type { BillingMode } from "@platform/module-contracts";
import type { BillingMode, PlatformFeatureFlag, PlatformProductDefinition } from "@platform/module-contracts";

import { productDefinition } from "../composition/product-definition";

/**
 * Platform features default to enabled; the product definition is the only place that turns one
 * off. Nothing here reads an env var: which surfaces exist is a property of the product, not of
 * the deployment, and a deployment-time toggle would let two environments of the same product
 * disagree about what the API serves.
 */
const definition: PlatformProductDefinition = productDefinition;
export const applicationId = definition.id;
const contributedFeatures: Partial<Record<PlatformFeatureFlag, boolean>> = definition.features ?? {};

function featureEnabled(feature: PlatformFeatureFlag) {
  return contributedFeatures[feature] ?? true;
}

export const applicationConfig = {
  billing: {
    mode: productDefinition.billing.mode as BillingMode,
  },
  features: {
    billing: productDefinition.billing.enabled,
    notifications: featureEnabled("notifications"),
    discounts: featureEnabled("discounts"),
    vouchers: featureEnabled("vouchers"),
  },
} as const;

export type ApplicationFeatureFlag = keyof typeof applicationConfig.features;

export function isFeatureEnabled(feature: ApplicationFeatureFlag) {
  return applicationConfig.features[feature];
}

export type ApplicationConfig = typeof applicationConfig;
