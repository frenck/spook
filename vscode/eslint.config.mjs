import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import sortImports from "eslint-plugin-simple-import-sort";
import tseslint from "typescript-eslint";

// A name that starts with an underscore says that nobody uses it.
const unused = {
  argsIgnorePattern: "^_",
  destructuredArrayIgnorePattern: "^_",
  varsIgnorePattern: "^_",
};

export default defineConfig(
  {
    ignores: ["dist/", ".vscode-test/", ".vscode-test-web/", "test-failures/"],
  },
  js.configs.recommended,
  {
    plugins: { "simple-import-sort": sortImports },
    rules: {
      "simple-import-sort/imports": "error",
      "simple-import-sort/exports": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "object-shorthand": "error",
      "no-unused-vars": ["error", unused],
      // TypeScript knows the globals of Node and of a browser, ESLint does not.
      "no-undef": "off",
      // Control characters are looked for on purpose, to take them out.
      "no-control-regex": "off",
      // The cause of an error decides what somebody is told about a connection,
      // so it goes along on purpose or not at all.
      "preserve-caught-error": "off",
      // A callback can come before the value it asks about.
      "prefer-const": [
        "error",
        { destructuring: "all", ignoreReadBeforeAssign: true },
      ],
    },
  },
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { disallowTypeAnnotations: false },
      ],
      // An option like `finish` may be async: what calls it does not wait.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { properties: false } },
      ],
      // Home Assistant answers with an error that is a plain object, and it goes
      // on as it is.
      "@typescript-eslint/only-throw-error": "off",
      "@typescript-eslint/prefer-promise-reject-errors": "off",
      "@typescript-eslint/no-unused-vars": ["error", unused],
      // The objects of this extension are closures: their functions need no `this`.
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true },
      ],
    },
  },
  {
    // Still to do, a folder at a time. A rule leaves this list when it is clean.
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
    },
  },
  {
    // A fake holds what its test needs, and is no complete Home Assistant or VS Code.
    files: ["test/**/*.ts"],
    rules: {
      // A fake may answer at once where VS Code takes its time.
      "@typescript-eslint/await-thenable": "off",
      "@typescript-eslint/no-base-to-string": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-implied-eval": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/no-this-alias": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-function-type": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      // node:test waits for its own tests. Awaiting them would run them one by one.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              name: ["test", "it", "describe", "suite"],
              package: "node:test",
            },
          ],
        },
      ],
    },
  },
);
