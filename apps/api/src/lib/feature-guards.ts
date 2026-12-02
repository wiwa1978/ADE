import type { MiddlewareHandler } from "hono";

import { applicationConfig, isFeatureEnabled, type ApplicationFeatureFlag } from "../config/application";
import { notFound } from "./http";
import { getBillingMode, type BillingMode } from "./billing-mode";

/**
 * Mounts a disabled feature as absent rather than forbidden.
 *
 * A 403 would confirm the surface exists in this deployment; a product that switched the feature
 * off has no such surface at all, so the routes answer exactly like any unrouted path.
 */
export function featureGate(feature: ApplicationFeatureFlag): MiddlewareHandler {
  return async (c, next) => {
    if (!isFeatureEnabled(feature)) return notFound(c);
    await next();
  };
}

export function createFeatureDisabledError(feature: ApplicationFeatureFlag) {
  return new Error(`Feature disabled: ${feature}`);
}

export function createBillingModeDisabledError(mode: BillingMode) {
  return new Error(`Billing mode disabled: ${mode}`);
}

export function isBillingModeDisabledError(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith("Billing mode disabled: ");
}

export function getBillingModeDisabledErrorMessage(error: unknown) {
  return isBillingModeDisabledError(error) ? error.message : null;
}

export function ensureFeatureEnabled(feature: ApplicationFeatureFlag) {
  if (!applicationConfig.features[feature]) {
    throw createFeatureDisabledError(feature);
  }
}

export function ensureBillingEnabled() {
  ensureFeatureEnabled("billing");
}

export function ensureCreditBillingEnabled() {
  ensureBillingEnabled();

  if (getBillingMode() !== "credits") {
    throw createBillingModeDisabledError("credits");
  }
}

export function ensureSubscriptionBillingEnabled() {
  ensureBillingEnabled();

  if (getBillingMode() !== "subscriptions") {
    throw createBillingModeDisabledError("subscriptions");
  }
}

export function ensureTransactionBillingEnabled() {
  ensureBillingEnabled();

  if (getBillingMode() !== "transactions") {
    throw createBillingModeDisabledError("transactions");
  }
}
