import { getPublicRuntimeConfig } from "@platform/frontend-shared/runtime-config";

export function getMainAppDashboardUrl(locale: string) {
  const config = getPublicRuntimeConfig();
  const base = config.NEXT_PUBLIC_MAIN_APP_URL || config.NEXT_PUBLIC_APP_URL;
  if (!base) return "";

  const normalized = base.replace(/\/$/, "");
  return `${normalized}/${locale}/dashboard`;
}
