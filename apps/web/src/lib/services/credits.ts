import { createCreditsApi } from "@platform/frontend-shared/credits";

import { apiRequest } from "@/lib/api/client";
import { getMyApplicationConfig, redeemMyVoucher } from "@/lib/api/me";

const creditsApi = createCreditsApi(apiRequest);

export async function getCreditBalance() {
  const result = await creditsApi.getBalance();
  return result.data;
}

export async function getCreditHistory(limit: number = 50) {
  const result = await creditsApi.getHistory(limit);
  return result.data;
}

export async function getCreditPurchases(limit: number = 50) {
  const result = await creditsApi.getPurchases(limit);
  return result.data;
}

export async function downloadInvoice(paymentId: string) {
  return creditsApi.downloadInvoice(paymentId);
}

export async function redeemVoucher(code: string) {
  return redeemMyVoucher(code);
}

/** UI hint only; the feature endpoint performs authoritative, atomic admission. */
export async function canUseFeature(feature: string) {
  return (await getMyApplicationConfig()).capabilities?.includes(feature) ?? false;
}

export async function requireCredits(feature: string) {
  if (!await canUseFeature(feature)) throw new Error(`Feature is not available: ${feature}`);
}
