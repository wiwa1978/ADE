import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    dedupe: ["next-intl", "react", "react-dom"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "server-only": path.resolve(__dirname, "./tests/mocks/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    env: {
      NEXT_PUBLIC_APP_URL: "http://localhost:3100",
      NEXT_PUBLIC_APP_NAME: "SaaS Platform Test",
      NEXT_PUBLIC_API_URL: "http://localhost:8787",
    },
    include: ["tests/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
  },
});
