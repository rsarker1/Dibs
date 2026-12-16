import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    coverage: {
      provider: "v8",
      // Only the money math has a coverage target (spec §10.1): 100%, enforced in CI.
      include: ["packages/split-math/src/**/*.ts"],
      reporter: ["text-summary", "text"],
      thresholds: {
        "packages/split-math/src/**": {
          lines: 100,
          branches: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
  },
});
