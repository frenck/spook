// The packaged extension in VS Code on the desktop, for what code-server does
// not have: a tab with a browser in it. The window stays hidden.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { downloadAndUnzipVSCode } from "@vscode/test-electron";
import { _electron } from "playwright";

// Like the desktop tests: a copy of the extension that starts with the session
// of the test home. Installed, because VS Code gives an extension that is being
// developed a theme of its own choice.
function installed(root) {
  const extensions = join(root, "desktop-extensions");
  if (existsSync(extensions)) return extensions;
  mkdirSync(extensions);
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const extension = join(extensions, "frenck.spook");
  renameSync(join(root, "extension"), extension);
  copyFileSync(
    "test/activation/desktop-session.cjs",
    join(extension, "session.cjs"),
  );
  const file = join(extension, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...manifest, main: "./session.cjs" }));
  return extensions;
}

// VS Code only hides the window of a test. This test never ends by itself.
function endlessTest(root) {
  const folder = join(root, "endless");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({
      name: "endless",
      publisher: "spook-test",
      version: "1.0.0",
      engines: { vscode: "*" },
    }),
  );
  writeFileSync(
    join(folder, "test.cjs"),
    "exports.run = () => new Promise(() => {});\n",
  );
  return folder;
}

export async function desktopWindow({
  root,
  profile,
  folder,
  home,
  session,
  locale,
  size,
  answer,
  check,
}) {
  const executablePath =
    process.env.SPOOK_CODE_EXECUTABLE ??
    (await downloadAndUnzipVSCode({
      cachePath: resolve("node_modules/.cache/vscode-test-electron"),
    }));
  const extensions = installed(root);
  const test = endlessTest(root);
  writeFileSync(join(root, "session"), JSON.stringify(session), {
    flag: "wx",
    mode: 0o600,
  });
  const app = await _electron.launch({
    executablePath,
    // The page in the tab is as light or dark as VS Code says.
    colorScheme: null,
    args: [
      ...(folder.includes("://") ? ["--folder-uri", folder] : [folder]),
      "--hidden-window",
      "--extensionDevelopmentPath=" + test,
      "--extensionTestsPath=" + join(test, "test.cjs"),
      "--user-data-dir=" + profile,
      "--extensions-dir=" + extensions,
      "--locale=" + locale,
      // The same colors and sharpness on every screen.
      "--force-color-profile=srgb",
      "--force-device-scale-factor=2",
      "--force-disable-user-env",
      "--use-inmemory-secretstorage",
      "--skip-welcome",
      "--disable-workspace-trust",
      "--disable-updates",
      "--disable-telemetry",
      "--disable-gpu",
    ],
    env: {
      PATH: process.env.PATH,
      HOME: profile,
      SPOOK_TEST_ROOT: root,
      SPOOK_TEST_HOME: home.url,
      ...(answer && { SPOOK_TEST_ANSWER: answer }),
    },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(
      ({ BrowserWindow }, { width, height }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(width, height),
      size,
    );
    await page.locator(".monaco-workbench").waitFor();
    await check(page);
  } finally {
    await app.close();
  }
}
