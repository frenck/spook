import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Run only the pinned extension and settings blocks in a disposable profile.
const startupBlocks = [
  "# Keep user-installed extensions in the preview.",
  "",
  "# Ensure user extensions folder exists",
  "mkdir -p /data/vscode/extensions",
  "",
  "# Sets up default user settings on first start.",
  "if ! bashio::fs.file_exists '/data/vscode/User/settings.json'; then",
  "    mkdir -p /data/vscode/User \\",
  '        || bashio::exit.nok "Could not create persistent storage folder."',
  "",
  "    cp /root/.code-server/settings.json /data/vscode/User/settings.json",
  "fi",
  "",
  "# Upgrade settings.json is still default from previous version.",
  'current=$(sha512sum /data/vscode/User/settings.json|cut -d " " -f 1)',
  'if [[ " ${PREVIOUS_DEFAULT_CONFIG_HASHES[*]} " == *" ${current} "* ]]; then',
  "    cp /root/.code-server/settings.json /data/vscode/User/settings.json",
  "fi",
  "",
].join("\n");

export async function checkStartup(app, originalSettingsFile, profile) {
  const root = join(app, "rootfs");
  const init = await readFile(
    join(root, "etc/s6-overlay/s6-rc.d/init-code-server/run"),
    "utf8",
  );
  const hashes = init.match(
    /^readonly -a PREVIOUS_DEFAULT_CONFIG_HASHES=\(\n(?:    [a-f0-9]{128}\n)+\)$/gm,
  );
  assert.equal(hashes?.length, 1, "Unexpected Studio settings hash list");
  assert.ok(
    init.endsWith("\n" + startupBlocks),
    "Unexpected Studio settings setup",
  );
  const script = [
    "set -euo pipefail",
    'bashio::fs.file_exists() { test -f "$1"; }',
    "bashio::exit.nok() { exit 1; }",
    'if ! command -v sha512sum >/dev/null; then sha512sum() { shasum -a 512 "$@"; }; fi',
    hashes[0],
    init
      .slice(-startupBlocks.length)
      .replaceAll("/data/vscode/", "./")
      .replaceAll("/root/.code-server/settings.json", "defaults.json"),
  ].join("\n");

  const defaults = await readFile(
    join(root, "root/.code-server/settings.json"),
  );
  const original = await readFile(originalSettingsFile);
  assert.notDeepEqual(original, defaults);
  const edited = Buffer.from(
    JSON.stringify({ ...JSON.parse(original), "spookTest.marker": "Keep me" }) +
      "\n",
  );
  const scratch = await mkdtemp(join(tmpdir(), "spook-startup-"));
  try {
    for (const [name, initial, expected] of [
      ["fresh", undefined, defaults],
      ["edited", edited, edited],
      ["original", original, defaults],
    ]) {
      const cwd = join(scratch, name);
      await mkdir(cwd);
      await writeFile(join(cwd, "defaults.json"), defaults);
      const file = join(cwd, "User/settings.json");
      if (initial) {
        await mkdir(join(cwd, "User"));
        await writeFile(file, initial);
      }
      const copies = [
        "redhat.vscode-yaml-tools-1.0.0",
        "frenck.spook-1.0.0",
        "keesschollaart.vscode-home-assistant-2.2.0",
      ];
      if (initial) {
        for (const id of copies) {
          const directory = join(cwd, "extensions", id);
          await mkdir(directory, { recursive: true });
          await writeFile(join(directory, "marker"), id);
        }
      }
      execFileSync("/bin/bash", ["--noprofile", "--norc"], {
        cwd,
        input: script,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      });
      if (initial) {
        for (const id of copies)
          assert.equal(
            await readFile(join(cwd, "extensions", id, "marker"), "utf8"),
            id,
          );
      }
      const result = await readFile(file);
      assert.deepEqual(result, expected, name + " Studio settings");
      if (name === "original") {
        await mkdir(join(profile, "User"), { recursive: true });
        await writeFile(join(profile, "User/settings.json"), result, {
          flag: "wx",
        });
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
