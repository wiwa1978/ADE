import { z } from "zod";

import { countResultSchema, notificationSchema, successResultSchema } from "@platform/contracts/wire";
import { apiRoutes } from "@platform/contracts/ts";

import type { ApiRequest } from "./credits";

const notificationsResponseSchema = successResultSchema(z.array(notificationSchema));
const activeBannerResponseSchema = successResultSchema(notificationSchema.nullable());
const markReadResponseSchema = successResultSchema(z.object({ marked: z.boolean() }));
const deleteNotificationResponseSchema = successResultSchema(z.object({ deleted: z.boolean() }));

export function createNotificationsApi(apiRequest: ApiRequest) {
  return {
    async list(limit = 20) {
      return notificationsResponseSchema.parse(await apiRequest<unknown>(apiRoutes.me.notifications(limit)));
    },
    async getUnreadCount() {
      return countResultSchema.parse(await apiRequest<unknown>(apiRoutes.me.unreadNotificationsCount));
    },
    async getActiveBanner() {
      return activeBannerResponseSchema.parse(await apiRequest<unknown>(apiRoutes.me.activeBannerNotification));
    },
    async markAsRead(notificationId: string) {
      return markReadResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.markNotificationRead(notificationId), {
          method: "POST",
        }),
      );
    },
    async markAllAsRead() {
      return markReadResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.markAllNotificationsRead, {
          method: "POST",
        }),
      );
    },
    async delete(notificationId: string) {
      return deleteNotificationResponseSchema.parse(
        await apiRequest<unknown>(apiRoutes.me.deleteNotification(notificationId), {
          method: "DELETE",
        }),
      );
    },
  };
}
