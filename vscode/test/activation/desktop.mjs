import { reportHost } from "./host-report.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { writeFixtures } from "./web/fixtures.mjs";

const root = mkdtempSync(join(tmpdir(), "spook-desktop-"));
let home;
try {
  const folder = join(root, "home");
  writeFixtures(folder);
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const extension = join(root, "extension");
  const passed = join(root, "passed");
  const hidden = process.argv.includes("--hidden");
  const minimum = process.argv.includes("--minimum");
  if (minimum && hidden)
    throw new Error(
      "Run the minimum VS Code version on a display or under Xvfb",
    );
  const manifest = JSON.parse(
    readFileSync(join(extension, "package.json"), "utf8"),
  );
  const version = minimum
    ? manifest.engines.vscode.replace(/^\^/, "")
    : "stable";
  const executable =
    process.env.SPOOK_CODE_EXECUTABLE ??
    (await downloadAndUnzipVSCode({
      version,
      cachePath: resolve("node_modules/.cache/vscode-test-electron"),
    }));
  if (process.argv.includes("--connected")) {
    const { assistant } = await import("./web/home/assistant.mjs");
    home = await assistant(
      join(root, "server"),
      undefined,
      "dist/spook.zip",
      (session) => {
        writeFileSync(join(root, "session"), JSON.stringify(session), {
          flag: "wx",
          mode: 0o600,
        });
      },
    );
    // Change only the test copy's entry point. The wrapper seeds the real
    // VS Code context and then loads the packaged desktop bundle verbatim.
    copyFileSync(
      "test/activation/desktop-session.cjs",
      join(extension, "session.cjs"),
    );
    writeFileSync(
      join(extension, "package.json"),
      JSON.stringify({ ...manifest, main: "./session.cjs" }),
    );
  }
  await runTests({
    vscodeExecutablePath: hidden ? process.execPath : executable,
    extensionDevelopmentPath: extension,
    extensionTestsPath: resolve("test/activation/desktop.cjs"),
    extensionTestsEnv: {
      SPOOK_TEST_ROOT: root,
      SPOOK_TEST_HOME: home?.url,
      SPOOK_TEST_VERSION: minimum ? version : undefined,
      HASS_SERVER: undefined,
      HASS_TOKEN: undefined,
      SUPERVISOR_TOKEN: undefined,
      VSCODE_IPC_HOOK_CLI: undefined,
      VSCODE_IPC_HOOK: undefined,
      VSCODE_PORTABLE: undefined,
      VSCODE_EXTENSIONS: undefined,
      ELECTRON_RUN_AS_NODE: undefined,
    },
    launchArgs: [
      ...(hidden
        ? [resolve("test/activation/hidden-desktop.mjs"), executable]
        : []),
      folder,
      "--user-data-dir=" + join(root, "profile"),
      "--extensions-dir=" + join(root, "extensions"),
      "--use-inmemory-secretstorage",
      "--disable-telemetry",
      "--disable-gpu",
    ],
  });
  if (!existsSync(passed)) throw new Error("Desktop checks did not finish");
  if (home) {
    for (const kind of ["Automation", "Script", "Dashboard"])
      assert.equal(await home.read(kind), "Desktop " + kind);
    const { dashboard, browserDashboard } =
      await import("./web/home/dashboard.mjs");
    assert.deepEqual(
      await dashboard(home.url, home.token),
      browserDashboard("Desktop Dashboard"),
    );
  }
  reportHost(
    home ? "Desktop managed editing" : "Desktop offline editing",
    manifest.version,
    readFileSync(passed, "utf8"),
  );
} finally {
  try {
    await home?.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
