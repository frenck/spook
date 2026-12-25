import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { stringify } from "yaml";

import { checkRollbackStartup } from "./rollback.mjs";

const launcher = "rootfs/etc/s6-overlay/s6-rc.d/code-server";
const config = {
  version: "6.1.301",
  slug: "spook_studio_preview",
  ingress: true,
  homeassistant_api: true,
  map: ["config:rw"],
};

test("rollback checks allow historical settings hashes and versions but reject startup and access changes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "spook-rollback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function stage(name, hash, extra = "") {
    const app = join(root, name);
    const directory = join(
      app,
      "rootfs/etc/s6-overlay/s6-rc.d/init-code-server",
    );
    await mkdir(directory, { recursive: true });
    await mkdir(join(app, launcher));
    await writeFile(join(app, launcher, "run"), "exec code-server\n");
    await writeFile(
      join(app, "config.yaml"),
      stringify(
        name === "current" ? { ...config, version: "6.1.304" } : config,
      ),
    );
    await writeFile(
      join(directory, "run"),
      [
        "readonly -a PREVIOUS_DEFAULT_CONFIG_HASHES=(",
        "    " + hash.repeat(128),
        ")",
        "# Keep user-installed extensions in the preview.",
        extra,
      ].join("\n"),
    );
    return app;
  }
  const current = await stage("current", "a");
  await checkRollbackStartup(current, await stage("version-only", "a"));
  await checkRollbackStartup(current, await stage("older", "b"));
  const changedLauncher = await stage("launcher", "a");
  await writeFile(
    join(changedLauncher, launcher, "run"),
    "exec code-server --auth none\n",
  );
  await assert.rejects(
    checkRollbackStartup(current, changedLauncher),
    /launcher/i,
  );
  for (const [key, value] of Object.entries({
    ingress: false,
    homeassistant_api: false,
    slug: "other_studio",
    map: ["config:ro"],
  })) {
    const app = await stage(key, "a");
    await writeFile(
      join(app, "config.yaml"),
      stringify({ ...config, [key]: value }),
    );
    await assert.rejects(
      checkRollbackStartup(current, app),
      /configuration/i,
      key,
    );
  }
  const linked = join(root, "linked");
  await symlink(current, linked, "dir");
  await assert.rejects(
    checkRollbackStartup(current, linked),
    /staged app directory/,
  );
  const indirect = await stage("indirect", "a");
  const init = "rootfs/etc/s6-overlay/s6-rc.d/init-code-server/run";
  await rm(join(indirect, init));
  await symlink(join(current, init), join(indirect, init));
  await assert.rejects(
    checkRollbackStartup(current, indirect),
    /regular staged file/,
  );
  const changed = await stage("changed", "c", "unknown setup");
  await assert.rejects(
    checkRollbackStartup(current, changed),
    /Unrecognized Studio startup/,
  );
  const old = await stage(
    "legacy",
    "d",
    "rm -f -r /data/vscode/extensions/${extension,,}*",
  );
  await writeFile(
    join(old, "vscode.extensions"),
    "example.one#1.0.0\nredhat.vscode-yaml#2.0.0\n",
  );
  await assert.rejects(
    checkRollbackStartup(current, old),
    /redhat\.vscode-yaml-tools/,
  );
});
