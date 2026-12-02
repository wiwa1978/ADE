export type PublicRuntimeConfig = {
  NEXT_PUBLIC_APP_URL?: string;
  NEXT_PUBLIC_APP_NAME?: string;
  NEXT_PUBLIC_API_URL?: string;
  NEXT_PUBLIC_ADMIN_APP_URL?: string;
  NEXT_PUBLIC_MAIN_APP_URL?: string;
};

declare global {
  interface Window {
    __PUBLIC_RUNTIME_CONFIG__?: PublicRuntimeConfig;
  }
}

export function getPublicRuntimeConfig(): PublicRuntimeConfig {
  if (typeof window !== "undefined") {
    if (!window.__PUBLIC_RUNTIME_CONFIG__) {
      throw new Error("Public runtime configuration was not loaded");
    }
    return window.__PUBLIC_RUNTIME_CONFIG__;
  }

  const read = (name: keyof PublicRuntimeConfig) => process.env[name];
  return {
    NEXT_PUBLIC_APP_URL: read("NEXT_PUBLIC_APP_URL"),
    NEXT_PUBLIC_APP_NAME: read("NEXT_PUBLIC_APP_NAME"),
    NEXT_PUBLIC_API_URL: read("NEXT_PUBLIC_API_URL"),
    NEXT_PUBLIC_ADMIN_APP_URL: read("NEXT_PUBLIC_ADMIN_APP_URL"),
    NEXT_PUBLIC_MAIN_APP_URL: read("NEXT_PUBLIC_MAIN_APP_URL"),
  };
}

export function serializePublicRuntimeConfig(config: PublicRuntimeConfig): string {
  return `window.__PUBLIC_RUNTIME_CONFIG__=${JSON.stringify(config).replace(/</g, "\\u003c")};`;
}
