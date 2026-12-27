import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the verified app's service script with a disposable config and
// dummy credentials. Capture exec arguments without starting a TCP listener.
export async function checkLauncher(rootfs) {
  const script = await readFile(
    join(rootfs, "etc/s6-overlay/s6-rc.d/code-server/run"),
    "utf8",
  );
  assert.ok(script.includes('config_path="/config"'));
  const root = await mkdtemp(join(tmpdir(), "spook-launch-"));
  try {
    const standard = join(root, "config");
    const alternate = join(root, "custom folder");
    await mkdir(standard);
    await mkdir(alternate);
    await writeFile(
      join(root, "code-server"),
      `#!/bin/bash
printf '%s\\0' "$PWD" "$HASS_SERVER" "$HASS_TOKEN" "$@"
`,
      { mode: 0o700 },
    );
    const input = [
      "set -euo pipefail",
      "bashio::log.info() { :; }",
      'bashio::config.has_value() { [[ "$1" == config_path && -n "$CUSTOM" ]]; }',
      'bashio::config() { printf "%s" "$CUSTOM"; }',
      "bashio::exit.nok() { exit 1; }",
      script.replace('config_path="/config"', 'config_path="$STANDARD"'),
    ].join("\n");
    function launch(custom, token) {
      return execFileSync("/bin/bash", ["--noprofile", "--norc"], {
        cwd: root,
        input,
        encoding: "utf8",
        stdio: "pipe",
        env: {
          PATH: root,
          STANDARD: standard,
          CUSTOM: custom,
          // Startup must overwrite inherited credentials even if the
          // Supervisor token disappeared between app sessions.
          HASS_SERVER: "https://previous.invalid/",
          HASS_TOKEN: "stale-fixture",
          SUPERVISOR_TOKEN: token,
        },
      });
    }
    // A bad custom mount must not silently open the default workspace.
    assert.throws(
      () => launch(join(root, "missing"), "fixture"),
      (error) => error.status === 1 && error.stdout === "",
    );
    for (const [custom, token] of [
      ["", "fixture"],
      [alternate, "fixture"],
      [alternate, undefined],
    ]) {
      const result = launch(custom, token);
      const folder = custom || standard;
      assert.deepEqual(result.split("\0"), [
        folder,
        "http://supervisor/core",
        token ?? "",
        "--port",
        "1337",
        "--user-data-dir",
        "/data/vscode",
        "--extensions-dir",
        "/data/vscode/extensions",
        "--host",
        "0.0.0.0",
        "--disable-telemetry",
        "--disable-update-check",
        "--auth",
        "none",
        folder,
        "",
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
