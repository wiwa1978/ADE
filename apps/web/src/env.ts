import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { getPublicRuntimeConfig } from "@platform/frontend-shared/runtime-config";

const publicConfig = getPublicRuntimeConfig();

export const env = createEnv({
  server: {
    NODE_ENV: z.enum(["development", "production", "test"]),
    INTERNAL_API_URL: z.string().url().optional(),
  },
  client: {
    NEXT_PUBLIC_APP_URL: z.string().url(),
    NEXT_PUBLIC_APP_NAME: z.string().nonempty(),
    NEXT_PUBLIC_API_URL: z.string().url().optional(),
    NEXT_PUBLIC_ADMIN_APP_URL: z.string().url().optional(),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    INTERNAL_API_URL: process.env.INTERNAL_API_URL,
    NEXT_PUBLIC_APP_URL: publicConfig.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_APP_NAME: publicConfig.NEXT_PUBLIC_APP_NAME,
    NEXT_PUBLIC_API_URL: publicConfig.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_ADMIN_APP_URL: publicConfig.NEXT_PUBLIC_ADMIN_APP_URL,
  },
});

export type Env = typeof env;
