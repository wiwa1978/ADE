import { createCreditsApi } from "@platform/frontend-shared/credits";
import { createMeApi } from "@platform/frontend-shared/me-api";
import { createNotificationsApi } from "@platform/frontend-shared/notifications";

import { serverApiRequest } from "./client.server";

const creditsApi = createCreditsApi(serverApiRequest);
const meApi = createMeApi(serverApiRequest);
const notificationsApi = createNotificationsApi(serverApiRequest);

export async function getMyApplicationConfigServer() {
  const result = await meApi.getApplicationConfig();
  return result.data;
}

export async function getMyApplicationConfigForLayoutServer() {
  try {
    return await getMyApplicationConfigServer();
  } catch {
    return undefined;
  }
}

export async function getUserProfileAddressServer() {
  const result = await meApi.getProfileAddress();
  return result.data;
}

export async function getCountriesServer(lang: "en" | "fr" | "nl") {
  return meApi.getCountries(lang);
}

export async function getMySubscriptionServer() {
  const result = await meApi.getSubscription();
  return result.data;
}

export async function getMySubscriptionPaymentsServer(limit = 50) {
  const result = await meApi.getSubscriptionPayments(limit);
  return result.data;
}

export async function getCreditPurchasesServer(limit = 50) {
  const result = await creditsApi.getPurchases(limit);
  return result.data;
}

export async function getCreditHistoryServer(limit = 50) {
  const result = await creditsApi.getHistory(limit);
  return result.data;
}

export async function getActiveBannerNotificationsServer() {
  try {
    const result = await notificationsApi.getActiveBanner();
    return { success: true, data: result.data };
  } catch {
    return { success: false, data: null };
  }
}

export async function getCreditBalanceServer() {
  const result = await creditsApi.getBalance();
  return result.data;
}

export async function getMyTransactionBasketServer() {
  const result = await meApi.getTransactionBasket();
  return result.data;
}

export async function getMyTransactionOrdersServer() {
  const result = await meApi.getTransactionOrders();
  return result.data;
}

export async function getMyTransactionOrderServer(orderId: string) {
  const result = await meApi.getTransactionOrder(orderId);
  return result.data;
}

export async function getMyTransactionEntitlementsServer() {
  const result = await meApi.getTransactionEntitlements();
  return result.data;
}
