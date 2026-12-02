"use client";

import { createAppClientLogger } from "@platform/frontend-shared";

import { env } from "@/env";

const { installConsoleLogBridge, logger: clientLogger } = createAppClientLogger({
  apiUrl: env.NEXT_PUBLIC_API_URL,
  appUrl: env.NEXT_PUBLIC_APP_URL,
});

export { clientLogger, installConsoleLogBridge };
