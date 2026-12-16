import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

// Lint snippets through the repo's real ESLint config, as if they lived in split-math.
// Type-aware rules are switched off so snippets don't need to exist on disk.
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfig: [
    tseslint.configs.disableTypeChecked,
    { languageOptions: { parserOptions: { projectService: false } } },
  ],
});

async function floatBanMessages(code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${repoRoot}/${file}` });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "no-restricted-syntax")
    .map((m) => m.message);
}

const SOURCE = "packages/split-math/src/sample.ts";

describe("split-math float ban", () => {
  it.each([
    ["division", "export const f = (a: number) => a / 2;"],
    ["divide-assign", "export function f(a: number) { a /= 2; return a; }"],
    ["Math.round", "export const f = (a: number) => Math.round(a);"],
    ["Math.floor", "export const f = (a: number) => Math.floor(a);"],
    ["Math.ceil", "export const f = (a: number) => Math.ceil(a);"],
    ["Math.trunc", "export const f = (a: number) => Math.trunc(a);"],
    ["toFixed", "export const f = (a: number) => a.toFixed(2);"],
    ["parseFloat", "export const f = (s: string) => parseFloat(s);"],
    ["Number.parseFloat", "export const f = (s: string) => Number.parseFloat(s);"],
  ])("flags %s in split-math source", async (_label, code) => {
    expect(await floatBanMessages(code, SOURCE)).toHaveLength(1);
  });

  it("allows integer-safe operations", async () => {
    const code = "export const f = (a: bigint, b: number) => [a * 2n, a % 3n, b + 1, Math.max(b, 0)];";
    expect(await floatBanMessages(code, SOURCE)).toEqual([]);
  });

  it("exempts the one division helper", async () => {
    const code = "export const f = (a: bigint, b: bigint) => a / b;";
    expect(await floatBanMessages(code, "packages/split-math/src/divide.ts")).toEqual([]);
  });

  it("does not apply outside split-math", async () => {
    const code = "export const f = (a: number) => a / 2;";
    expect(await floatBanMessages(code, "apps/web/src/sample.ts")).toEqual([]);
  });
});
