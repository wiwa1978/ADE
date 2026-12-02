import { createCreditsApi } from "@platform/frontend-shared/credits";
import { createMeApi } from "@platform/frontend-shared/me-api";
import { createNotificationsApi } from "@platform/frontend-shared/notifications";

import { apiRequest } from "./client";

export type { CountryRecord } from "@platform/frontend-shared/me-api";

const creditsApi = createCreditsApi(apiRequest);
const notificationsApi = createNotificationsApi(apiRequest);
const meApi = createMeApi(apiRequest);

export async function getMyCreditBalance() {
  const result = await creditsApi.getBalance();
  return result.data;
}

export async function getMyApplicationConfig() {
  const result = await meApi.getApplicationConfig();
  return result.data;
}

export async function getMyCreditHistory(limit = 50) {
  const result = await creditsApi.getHistory(limit);
  return result.data;
}

export async function getMyCreditPurchases(limit = 50) {
  const result = await creditsApi.getPurchases(limit);
  return result.data;
}

export async function downloadMyInvoice(paymentId: string) {
  return creditsApi.downloadInvoice(paymentId);
}

export async function redeemMyVoucher(code: string) {
  return meApi.redeemVoucher(code);
}

export async function getMyNotifications(limit = 20) {
  const result = await notificationsApi.list(limit);
  return result.data;
}

export async function getMyActiveBannerNotification() {
  const result = await notificationsApi.getActiveBanner();
  return result.data;
}

export async function getMyUnreadNotificationsCount() {
  const result = await notificationsApi.getUnreadCount();
  return result.data.count;
}

export async function markMyNotificationAsRead(notificationId: string) {
  return notificationsApi.markAsRead(notificationId);
}

export async function markAllMyNotificationsAsRead() {
  return notificationsApi.markAllAsRead();
}

export async function deleteMyNotification(notificationId: string) {
  return notificationsApi.delete(notificationId);
}

export async function getCountries(lang: "en" | "fr" | "nl") {
  return meApi.getCountries(lang);
}

export async function createCheckoutSession(packageKey: string, idempotencyKey?: string) {
  return meApi.createCheckoutSession(packageKey, undefined, undefined, idempotencyKey);
}
