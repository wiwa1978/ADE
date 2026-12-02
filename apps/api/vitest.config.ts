import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "../../packages/auth-client/tests/**/*.test.ts"],
    exclude: ["tests/integration/**/*.integration.test.ts"],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: "v8",
      allowExternal: true,
      reporter: ["text", "json-summary", "lcov"],
      include: ["src/**/*.ts", "../../packages/auth-core/src/**/*.ts", "../../packages/payments-core/src/**/*.ts"],
      exclude: [
        "src/server.ts",
        "src/bootstrap.ts",
        "src/openapi.ts",
        "src/db/migrations/**",
        "src/composition/maintenance/**",
        "src/**/*.d.ts",
        // V8 uncovered-file remapping currently trips over raw external TypeScript declaration-heavy
        // helpers in auth-core. Keep executable auth-core modules covered while excluding files that
        // only add noise to coverage output.
        "../../packages/auth-core/src/additional-fields.ts",
        "../../packages/auth-core/src/roles.ts",
        "../../packages/auth-core/src/types.ts",
        "../../packages/auth-core/src/index.ts",
      ],
      thresholds: {
        statements: 60,
        lines: 65,
        functions: 55,
        branches: 55,
      },
    },
  },
});
