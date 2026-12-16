import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "split-math",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
});
