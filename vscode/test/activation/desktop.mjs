import { reportHost } from "./host-report.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";
import { writeFixtures } from "./web/fixtures.mjs";

const root = mkdtempSync(join(realpathSync(tmpdir()), "spook-desktop-"));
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
  const emulateFocus = hidden || (minimum && process.platform === "darwin");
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
  const configuration = process.argv.includes("--configuration");
  if (configuration || process.argv.includes("--connected")) {
    const { assistant } = await import("./web/home/assistant.mjs");
    home = await assistant(
      join(root, "server"),
      configuration
        ? (config) => {
            mkdirSync(join(config, "packages/demo"), { recursive: true });
            mkdirSync(join(config, "custom_templates/lib"), {
              recursive: true,
            });
            const macro = "custom_templates/lib/lighting.jinja";
            writeFileSync(
              join(config, macro),
              "{% macro dim() %}{{ 5 }}{% endmacro %}\n",
            );
            writeFileSync(
              join(config, "spook-workspace.json"),
              JSON.stringify({
                files: ["configuration.yaml", macro],
                writable: [macro],
                managed_directories: ["packages/demo"],
              }),
            );
          }
        : undefined,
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
    vscodeExecutablePath: emulateFocus ? process.execPath : executable,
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
      ...(emulateFocus
        ? [
            resolve("test/activation/hidden-desktop.mjs"),
            executable,
            ...(hidden ? ["--hidden-window"] : []),
          ]
        : []),
      ...(configuration
        ? ["--folder-uri", "spook-config://Canal%20House/home-test/config"]
        : [folder]),
      "--user-data-dir=" + join(root, "profile"),
      "--extensions-dir=" + join(root, "extensions"),
      "--use-inmemory-secretstorage",
      "--disable-telemetry",
      "--disable-gpu",
    ],
  });
  if (!existsSync(passed)) throw new Error("Desktop checks did not finish");
  if (home && !configuration) {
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
    configuration
      ? "Desktop remote configuration"
      : home
        ? "Desktop managed editing"
        : "Desktop offline editing",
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
