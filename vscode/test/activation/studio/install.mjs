import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function install(binary, profile, extensions, vsix) {
  function packaged(file) {
    return execFileSync("unzip", ["-p", resolve(vsix), "extension/" + file], {
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  const { publisher, name, version } = JSON.parse(
    packaged("package.json").toString(),
  );
  const id = publisher + "." + name;
  assert.equal(id, "frenck.spook");

  function cli(...args) {
    return execFileSync(
      binary,
      ["--user-data-dir", profile, "--extensions-dir", extensions, ...args],
      {
        encoding: "utf8",
        // code-server creates its own config and state outside VS Code's user data.
        env: {
          ...process.env,
          HOME: profile,
          CODE_SERVER_CONFIG: join(profile, "config.yaml"),
          VSCODE_IPC_HOOK_CLI: undefined,
          XDG_CONFIG_HOME: join(profile, "config"),
          XDG_DATA_HOME: join(profile, "data"),
          XDG_CACHE_HOME: join(profile, "cache"),
        },
      },
    );
  }

  cli("--install-extension", resolve(vsix), "--force");
  const installed = cli("--list-extensions", "--show-versions");
  assert.deepEqual(
    installed.split(/\r?\n/).filter((line) => line.startsWith(id + "@")),
    [id + "@" + version],
    installed,
  );
  const bundle = "dist/desktop.cjs";
  const path = join(extensions, id + "-" + version, bundle);
  assert.ok(
    readFileSync(path).equals(packaged(bundle)),
    "Unexpected bundle at " + path,
  );
  return version;
}
