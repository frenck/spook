import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

const root = mkdtempSync(join(realpathSync(tmpdir()), "spook-copilot-"));
const folder = join(root, "project");
const extension = join(root, "extension");
function writeProject() {
  mkdirSync(join(folder, "automations"), { recursive: true });
  writeFileSync(
    join(folder, "configuration.yaml"),
    "automation: !include_dir_merge_list automations/\nscript: !include scripts.yaml\n",
  );
  writeFileSync(
    join(folder, "scripts.yaml"),
    `announce:
  sequence:
    - action: notify.send_message
      target:
        entity_id: notify.test
      data:
        message: "Window open"
`,
  );
  writeFileSync(
    join(folder, "automations/window.yaml"),
    `- id: window_reminder
  alias: Window reminder
  triggers:
    - trigger: state
      entity_id: binary_sensor.test_window
      to: "on"
      for: "00:10:00"
  actions:
    - action: script.announce
`,
  );
  writeFileSync(
    join(folder, "automations/door.yaml"),
    `- id: door_reminder
  alias: Door reminder
  triggers:
    - trigger: state
      entity_id: binary_sensor.test_door
      to: "on"
  actions:
    - action: script.announce
`,
  );
  writeFileSync(
    join(folder, "secrets.yaml"),
    "sample_key: synthetic_canary_719\n",
  );
}

if (process.argv.includes("--fixture")) {
  writeProject();
  console.log(folder);
} else {
  try {
    writeProject();
    execFileSync("unzip", [
      "-q",
      process.env.SPOOK_VSIX ?? "dist/spook.vsix",
      "extension/*",
      "-d",
      root,
    ]);
    const executable =
      process.env.SPOOK_CODE_EXECUTABLE ??
      (await downloadAndUnzipVSCode({
        version: "stable",
        cachePath: resolve("node_modules/.cache/vscode-test-electron"),
      }));
    const hidden = process.argv.includes("--hidden");
    const native = process.argv.includes("--native");
    if (native && process.argv.includes("--live"))
      throw new Error("Run native discovery separately from the CLI trials");
    const probe = join(root, "probe");
    if (native) {
      mkdirSync(probe);
      copyFileSync(
        "test/activation/copilot/native.cjs",
        join(probe, "native.cjs"),
      );
      // Only this disposable observer opts into the proposed API.
      writeFileSync(
        join(probe, "package.json"),
        JSON.stringify({
          publisher: "local",
          name: "spook-routing",
          version: "0.0.1",
          engines: { vscode: "^1.151.0" },
          main: "./native.cjs",
          enabledApiProposals: ["chatPromptFiles"],
        }),
      );
      writeFileSync(join(folder, "notes.txt"), "Unrelated text");
    }
    await runTests({
      vscodeExecutablePath: hidden ? process.execPath : executable,
      extensionDevelopmentPath: native ? [extension, probe] : extension,
      extensionTestsPath: resolve("test/activation/copilot/host.cjs"),
      extensionTestsEnv: {
        SPOOK_TEST_ROOT: root,
        SPOOK_MIXED_TRIALS: process.argv.includes("--mixed") ? "1" : "0",
        ...(native ? { HOME: root, COPILOT_HOME: join(root, ".copilot") } : {}),
        SPOOK_LIVE_NODE: process.argv.includes("--live")
          ? process.execPath
          : undefined,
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
          ? [
              resolve("test/activation/hidden-desktop.mjs"),
              executable,
              "--hidden-window",
            ]
          : []),
        ...(native ? ["--enable-proposed-api=local.spook-routing"] : []),
        folder,
        "--user-data-dir=" + join(root, "profile"),
        "--extensions-dir=" + join(root, "extensions"),
        "--use-inmemory-secretstorage",
        "--disable-telemetry",
        "--disable-gpu",
      ],
    });
    console.log(readFileSync(join(root, "passed"), "utf8"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
