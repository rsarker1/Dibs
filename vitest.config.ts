import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["apps/*", "packages/*"],
    // split-math has no tests until #2; don't fail the run for an empty project.
    passWithNoTests: true,
  },
});
