import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/", "**/dist/", "**/coverage/"] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: {
          allowDefaultProject: ["vitest.config.ts"],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Money math is integer-only (spec §5). All division goes through src/divide.ts.
    files: ["packages/split-math/src/**/*.ts"],
    ignores: ["packages/split-math/src/divide.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...floatBan(
          "BinaryExpression[operator='/']",
          "AssignmentExpression[operator='/=']",
          "CallExpression[callee.object.name='Math'][callee.property.name=/^(round|floor|ceil|trunc)$/]",
          "MemberExpression[property.name='toFixed']",
          "CallExpression[callee.name='parseFloat']",
          "MemberExpression[object.name='Number'][property.name='parseFloat']",
        ),
      ],
    },
  },
  {
    files: ["**/*.js"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);

function floatBan(...selectors) {
  return selectors.map((selector) => ({
    selector,
    message: "No floating-point money math in split-math: use integer/BigInt operations, and divMod from divide.ts for division.",
  }));
}
