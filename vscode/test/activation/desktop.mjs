import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";
import { writeFixtures } from "./web/fixtures.mjs";

const root = mkdtempSync(join(tmpdir(), "spook-desktop-"));
try {
  const folder = join(root, "home");
  writeFixtures(folder);
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const extension = join(root, "extension");
  const passed = join(root, "passed");
  await runTests({
    vscodeExecutablePath: process.env.SPOOK_CODE_EXECUTABLE,
    cachePath: resolve("node_modules/.cache/vscode-test-electron"),
    extensionDevelopmentPath: extension,
    extensionTestsPath: resolve("test/activation/desktop.cjs"),
    extensionTestsEnv: {
      SPOOK_TEST_ROOT: root,
      HASS_SERVER: undefined,
      HASS_TOKEN: undefined,
      SUPERVISOR_TOKEN: undefined,
      VSCODE_IPC_HOOK_CLI: undefined,
    },
    launchArgs: [
      folder,
      "--user-data-dir=" + join(root, "profile"),
      "--extensions-dir=" + join(root, "extensions"),
      "--disable-telemetry",
      "--disable-gpu",
    ],
  });
  if (!existsSync(passed)) throw new Error("Desktop checks did not finish");
} finally {
  rmSync(root, { recursive: true, force: true });
}
