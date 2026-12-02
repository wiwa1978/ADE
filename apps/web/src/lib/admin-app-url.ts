import { getPublicRuntimeConfig } from "@platform/frontend-shared/runtime-config";

export function getAdminAppOverviewUrl() {
  const base = getPublicRuntimeConfig().NEXT_PUBLIC_ADMIN_APP_URL;
  if (!base) return "";

  return `${base.replace(/\/$/, "")}/admin/overview`;
}
