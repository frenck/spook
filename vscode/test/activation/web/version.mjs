import { resolve } from "node:path";

// Stable VS Code 1.100.0. test-web clears its cache when switching builds.
export const minimum = process.argv.includes("--minimum");
export const commit = minimum
  ? "19e0f9e681ecb8e5c09d8784acaa601316ca4571"
  : undefined;
export const testRunnerDataDir = resolve(
  "node_modules/.cache/vscode-test-web" + (minimum ? "-minimum" : ""),
);
