import { applicationConfig, type BillingMode } from "../config/application";

export type { BillingMode };

export function getBillingMode(): BillingMode {
  return applicationConfig.billing.mode;
}

export function isCreditBillingMode() {
  return getBillingMode() === "credits";
}

export function isSubscriptionBillingMode() {
  return getBillingMode() === "subscriptions";
}

export function isTransactionBillingMode() {
  return getBillingMode() === "transactions";
}

export function shouldExposeCreditBillingSurfaces() {
  return applicationConfig.features.billing && isCreditBillingMode();
}

export function shouldExposeSubscriptionBillingSurfaces() {
  return applicationConfig.features.billing && isSubscriptionBillingMode();
}

export function shouldExposeTransactionBillingSurfaces() {
  return applicationConfig.features.billing && isTransactionBillingMode();
}
