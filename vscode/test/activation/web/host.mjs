import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { reportHost } from "../host-report.mjs";
import { writeFixtures } from "./fixtures.mjs";
import { commit, testRunnerDataDir } from "./version.mjs";

// Serve only the packaged extension and disposable files. Never mount the
// checkout or the user's configuration in the browser.
const root = mkdtempSync(join(tmpdir(), "spook-web-"));
try {
  const tests = join(root, "tests");
  const folder = join(root, "home");
  mkdirSync(tests);
  writeFixtures(folder);
  writeFileSync(
    join(tests, "package.json"),
    JSON.stringify({
      name: "spook-test",
      publisher: "local",
      version: "0.0.1",
      engines: { vscode: "^1.100.0" },
    }),
  );
  copyFileSync(new URL("./run.cjs", import.meta.url), join(tests, "run.js"));
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const yaml = process.env.SPOOK_TEST_YAML_EXTENSION;
  const result = spawnSync(
    "vscode-test-web",
    [
      "--testRunnerDataDir",
      testRunnerDataDir,
      ...(commit ? ["--commit", commit] : []),
      "--quality",
      "stable",
      "--host",
      "localhost",
      "--port",
      "19397",
      "--browser",
      "chromium",
      "--headless",
      "--extensionDevelopmentPath",
      tests,
      "--extensionTestsPath",
      join(tests, "run.js"),
      "--extensionPath",
      join(root, "extension"),
      ...(yaml ? ["--extensionPath", resolve(yaml)] : []),
      folder,
    ],
    {
      encoding: "utf8",
      timeout: 120000,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  const output = result.stdout + "\n" + result.stderr;
  if (result.status !== 0) {
    console.error(output);
    throw new Error("VS Code web host failed");
  }
  const { engines, version } = JSON.parse(
    readFileSync(join(root, "extension/package.json"), "utf8"),
  );
  for (const marker of [
    "Spook web host checks passed " +
      (commit ? engines.vscode.replace(/^\^/, "") + " " : ""),
    ...(yaml ? ["Red Hat YAML coexistence passed"] : []),
  ]) {
    const line = output.split("\n").find((line) => line.includes(marker));
    if (!line) throw new Error("Missing test result: " + marker);
    console.log(line);
  }
  const resultLine = /Spook web host checks passed (\S+) (\S+)/.exec(output);
  if (resultLine?.[2] !== version)
    throw new Error("Web host loaded a different Spook version");
  reportHost("Web offline editing", version, resultLine[1]);
} finally {
  rmSync(root, { recursive: true, force: true });
}
