import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { chromium } from "playwright";
import { parse } from "yaml";
import { assistant, availablePort } from "../web/home/assistant.mjs";
import { checkStudioSignIn } from "./browse.mjs";
import {
  checkSeparatePanel,
  checkPreviewDrafts,
  stagePreviewDrafts,
  recoverPreviewDrafts,
} from "./preview-drafts.mjs";
import { checkPair } from "./pair.mjs";
import { ingressAddress } from "./ingress.mjs";
import { installProfileExtension } from "./profile-extension.mjs";
import { server } from "./server.mjs";

const source = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const rootfs = resolve(process.argv[2], "rootfs");
const root = mkdtempSync(join(tmpdir(), "spook-preview-"));
const directory = join(root, "code-server");
const profile = join(root, "profile");
const extensions = join(profile, "extensions");
const folder = join(root, "config");
const owners = new Set([
  "frenck.spook",
  "keesschollaart.vscode-home-assistant",
]);

// Built-in extensions can use a directory unrelated to their Marketplace ID.
function yamlOwners(path) {
  return readdirSync(path).filter((name) => {
    const file = join(path, name, "package.json");
    if (!existsSync(file)) return false;
    const { publisher, name: extension } = JSON.parse(
      readFileSync(file, "utf8"),
    );
    return owners.has(`${publisher}.${extension}`.toLowerCase());
  });
}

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
  const { version, artifacts } = JSON.parse(
    readFileSync("dist/release.json", "utf8"),
  );
  const app = parse(
    readFileSync(resolve(process.argv[2], "config.yaml"), "utf8"),
  );
  assert.equal(app.version, version);
  assert.equal(app.slug, "spook_studio_preview");
  assert.equal(app.boot, "manual");
  assert.equal(app.ingress, true);
  assert.equal(app.homeassistant_api, true);
  // The standalone server skips the app's Marketplace installation step.
  const installs = readFileSync(
    resolve(process.argv[2], "vscode.extensions"),
    "utf8",
  )
    .split("\n")
    .map((line) => line.split("#")[0].trim().toLowerCase());
  assert.deepEqual(
    installs.filter((id) => owners.has(id)),
    [],
  );
  for (const file of ["spook.vsix", "spook.zip"])
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join("dist", file)))
        .digest("hex"),
      artifacts[file],
      file,
    );

  // A preinstalled copy with the same version could mask a stale entry point.
  const builtins = join(directory, "lib/vscode/extensions");
  const bundled = join(builtins, "frenck.spook-" + version);
  assert.deepEqual(yamlOwners(builtins), ["frenck.spook-" + version]);
  const manifest = JSON.parse(
    readFileSync(join(bundled, "package.json"), "utf8"),
  );
  assert.equal(manifest.publisher + "." + manifest.name, "frenck.spook");
  assert.equal(manifest.version, version);
  const entry = join("extension", manifest.main);
  const pinned = execFileSync("unzip", ["-p", "dist/spook.vsix", entry], {
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.ok(readFileSync(join(bundled, manifest.main)).equals(pinned), entry);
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
  const context = await browser.newContext();
  const options = {
    directory,
    root,
    profile,
    extensions,
    folder,
    home,
    browser: context,
    installed: manifest.version,
    integration: app.version,
    panel: ingressAddress(await availablePort()),
  };
  async function checkSignIn(page, workbench) {
    let opened = false;
    const onPage = () => {
      opened = true;
    };
    context.on("page", onPage);
    try {
      await workbench
        .locator(".statusbar-item:visible")
        .filter({ hasText: "Test Home" })
        .first()
        .waitFor();
      await checkStudioSignIn(page, workbench);
      assert.ok(!opened, "Cancelling Studio sign-in opened a browser page");
    } finally {
      context.off("page", onPage);
    }
  }
  const settings = join(profile, "User/settings.json");
  let expectedSettings = readFileSync(settings, "utf8");

  // The earlier app must be a trusted, independently staged preview. Only
  // switch its Spook built-in while code-server is stopped. Keep the same
  // browser session, Ingress path, home, workspace and user profile.
  const previous = process.env.SPOOK_PREVIOUS_APP;
  if (previous) {
    assert.ok(
      isAbsolute(previous),
      "Use an absolute path for SPOOK_PREVIOUS_APP",
    );
    const checkProfile = installProfileExtension(extensions);
    generated["spookTest.marker"] = "Keep my settings";
    expectedSettings = JSON.stringify(generated, null, 2) + "\n";
    writeFileSync(settings, expectedSettings);
    const prior = parse(readFileSync(resolve(previous, "config.yaml"), "utf8"));
    assert.equal(prior.slug, app.slug);
    assert.match(prior.version, /^\d+\.\d+\.\d+$/);
    assert.ok(
      prior.version.localeCompare(version, "en", { numeric: true }) < 0,
    );
    const old = "frenck.spook-" + prior.version;
    const source = resolve(
      previous,
      "rootfs/usr/local/lib/code-server/lib/vscode/extensions",
    );
    assert.deepEqual(yamlOwners(source), [old]);
    const parked = join(root, "current");
    const retired = join(builtins, old);
    async function launchPrevious(check) {
      renameSync(bundled, parked);
      cpSync(join(source, old), retired, { recursive: true });
      await server({
        ...options,
        installed: prior.version,
        async check(page, workbench) {
          await check(page, workbench, home);
          await checkProfile(page, workbench);
        },
      });
      assert.equal(readFileSync(settings, "utf8"), expectedSettings);
      rmSync(retired, { recursive: true });
      renameSync(parked, bundled);
    }
    await launchPrevious(stagePreviewDrafts);
    await server({
      ...options,
      async check(page, workbench) {
        await checkPreviewDrafts(page, workbench, home);
        await checkProfile(page, workbench);
      },
    });
    assert.equal(readFileSync(settings, "utf8"), expectedSettings);
    await launchPrevious(checkPreviewDrafts);
    console.log(
      "Kept both drafts, settings and a user extension across built-in upgrade and rollback",
    );
  }
  await server({
    ...options,
    async check(page, workbench) {
      await checkSignIn(page, workbench);
      await checkPair(page, home, "Original", "Studio preview", workbench);
      if (!previous) await stagePreviewDrafts(page, workbench, home);
    },
  });
  // Code-server includes the app path in its workspace storage identity.
  // Keep the browser origin and profile and change only the path.
  await server({
    ...options,
    panel: ingressAddress(options.panel.port),
    check: (page, workbench) => checkSeparatePanel(page, workbench, home),
  });
  // Returning to the original panel should recover both saved copies.
  await server({
    ...options,
    async check(page, workbench) {
      await checkSignIn(page, workbench);
      await recoverPreviewDrafts(page, workbench, home);
    },
  });
  await context.close();
  assert.equal(readFileSync(settings, "utf8"), expectedSettings);
  assert.deepEqual(yamlOwners(extensions), []);
  console.log(
    "Built-in Spook " +
      version +
      " connected automatically and saved all three document kinds with the preview settings",
  );
} finally {
  await browser?.close();
  await home?.close();
  rmSync(root, { recursive: true, force: true });
}
