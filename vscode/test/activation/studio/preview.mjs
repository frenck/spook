import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { assistant } from "../web/home/assistant.mjs";
import { checkPair } from "./pair.mjs";
import { server } from "./server.mjs";

const source = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const rootfs = resolve(process.argv[2], "rootfs");
const root = mkdtempSync(join(tmpdir(), "spook-preview-"));
const directory = join(root, "code-server");
const profile = join(root, "profile");
const extensions = join(profile, "extensions");
const folder = join(root, "config");
let browser, home;
try {
  // Reproduce the app's COPY rootfs step in a disposable standalone server.
  for (const name of ["lib", "src", "out", "node_modules", "package.json"])
    cpSync(join(source, name), join(directory, name), {
      recursive: true,
      verbatimSymlinks: true,
    });
  cpSync(join(rootfs, "usr/local/lib/code-server"), directory, {
    recursive: true,
    force: false,
  });
  const { version } = JSON.parse(readFileSync("dist/release.json", "utf8"));
  const manifest = JSON.parse(
    readFileSync(
      join(
        directory,
        "lib/vscode/extensions",
        "frenck.spook-" + version,
        "package.json",
      ),
      "utf8",
    ),
  );
  assert.equal(manifest.version, version);
  mkdirSync(extensions, { recursive: true });
  mkdirSync(join(profile, "User"));
  cpSync(
    join(rootfs, "root/.code-server/settings.json"),
    join(profile, "User/settings.json"),
  );
  // Only the settings editor_preview.configure pins, not the upstream defaults.
  const generated = JSON.parse(
    readFileSync(join(rootfs, "root/.code-server/settings.json"), "utf8"),
  );
  const associations = generated["files.associations"];
  for (const pattern of [
    "configuration.yaml",
    "automations.yaml",
    "scripts.yaml",
    "scenes.yaml",
    "**/packages/**/*.yaml",
    "**/blueprints/**/*.yaml",
  ])
    assert.equal(associations[pattern], "spook-yaml", pattern);
  assert.equal(associations["*.yaml"], undefined);
  assert.equal(generated["[home-assistant]"], undefined);
  assert.deepEqual(generated["[spook-yaml]"], {
    ...generated["[yaml]"],
    "editor.defaultFormatter": "frenck.spook",
  });
  const inputTags = generated["yaml.customTags"].filter(
    (tag) => tag.split(/\s+/)[0] === "!input",
  );
  assert.deepEqual(inputTags, ["!input scalar"]);
  mkdirSync(folder);
  writeFileSync(
    join(folder, "configuration.yaml"),
    "homeassistant:\n  name: Test Home\n",
  );
  home = await assistant(root);
  browser = await chromium.launch();
  await server({
    directory,
    root,
    profile,
    extensions,
    folder,
    home,
    browser,
    installed: version,
    check: (page) => checkPair(page, home, "Original", "Studio preview"),
  });
  console.log(
    "Bundled Spook opened and saved an automation with the preview settings",
  );
} finally {
  await browser?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
