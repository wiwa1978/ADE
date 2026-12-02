import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { apiRoutes, sessionResponseSchema } from "@platform/contracts";
import { createServerSessionHelpers, normalizeBaseUrl } from "@platform/frontend-shared";

import { env } from "@/env";

const apiBaseUrl = normalizeBaseUrl(env.INTERNAL_API_URL || env.NEXT_PUBLIC_API_URL || env.NEXT_PUBLIC_APP_URL);

const sessionHelpers = createServerSessionHelpers({
  getHeaders: async () => {
    return new Headers({ cookie: (await cookies()).toString() });
  },
  getSession: async (headers) => {
    const cookieHeader = headers.get("cookie");
    if (!cookieHeader) {
      return null;
    }

    const response = await fetch(`${apiBaseUrl}${apiRoutes.admin.session}`, {
      method: "GET",
      headers: { cookie: cookieHeader },
      cache: "no-store",
    });

    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error(`Admin session API returned HTTP ${response.status}`);

    const parsed = sessionResponseSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error("Admin session API returned an invalid response");

    return { user: parsed.data.data };
  },
  redirectToLogin: () => redirect("/login"),
});

export const getCurrentSession = cache(sessionHelpers.getCurrentSession);
export const requireAuth = cache(sessionHelpers.requireAuth);
export const getServerSession = getCurrentSession;
