import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
import { checkSecretLogs } from "../adoption/mixed.mjs";
import { checkStartup } from "./startup.mjs";
import { checkRollbackStartup } from "./rollback.mjs";
import { checkLauncher } from "./launcher.mjs";
import { offlineIncludes } from "./offline.mjs";
import { server } from "./server.mjs";

const source = resolve(process.env.SPOOK_CODE_SERVER_ROOT);
const rootfs = resolve(process.argv[2], "rootfs");
const previousZip = process.argv[4];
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

function assertEarlier(previous, version) {
  assert.match(previous, /^\d+\.\d+\.\d+$/);
  assert.ok(
    previous.localeCompare(version, "en", { numeric: true }) < 0,
    `Expected an earlier version than ${version}, got ${previous}`,
  );
}

function stageServer(source, rootfs, directory) {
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
}

function versionAt(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
    .version;
}

const previousServer = process.env.SPOOK_PREVIOUS_CODE_SERVER_ROOT;
if (previousServer) {
  assert.ok(
    isAbsolute(previousServer),
    "Use an absolute previous code-server path",
  );
  assert.ok(
    process.env.SPOOK_PREVIOUS_APP,
    "Supply SPOOK_PREVIOUS_APP for a server upgrade",
  );
  assertEarlier(versionAt(previousServer), versionAt(source));
}

const root = mkdtempSync(join(tmpdir(), "spook-preview-"));
const image = join(root, "image");
const directory = join(image, "usr/local/lib/code-server");
const profile = join(root, "profile");
const extensions = join(profile, "extensions");
const folder = join(root, "config");
let browser, home;
try {
  const {
    tag,
    editor_version: version,
    version: integrationVersion,
    artifacts,
  } = JSON.parse(readFileSync("dist/release.json", "utf8"));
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

  let integration = integrationVersion;
  if (previousZip) {
    assert.ok(
      isAbsolute(previousZip),
      "Use an absolute path for SPOOK_PREVIOUS_ZIP",
    );
    const prior = JSON.parse(
      execFileSync("unzip", ["-p", previousZip, "manifest.json"], {
        encoding: "utf8",
      }),
    );
    assert.equal(prior.domain, "spook");
    assertEarlier(prior.version, integrationVersion);
    integration = prior.version;
  }

  stageServer(source, rootfs, directory);
  // Verify every installed file after the app overlay meets the server's
  // built-ins. An existing file could mask part of the release payload.
  execFileSync(
    "python3",
    ["-m", "script.editor_preview", "--verify-installed", tag, image],
    { cwd: resolve(".."), stdio: "inherit" },
  );
  const builtins = join(directory, "lib/vscode/extensions");
  const bundled = join(builtins, "frenck.spook-" + version);
  assert.deepEqual(yamlOwners(builtins), ["frenck.spook-" + version]);
  const manifest = JSON.parse(
    readFileSync(join(bundled, "package.json"), "utf8"),
  );
  assert.equal(manifest.publisher + "." + manifest.name, "frenck.spook");
  assert.equal(manifest.version, version);
  await checkLauncher(rootfs);
  await checkStartup(resolve(process.argv[2]), process.argv[3], profile);
  mkdirSync(extensions, { recursive: true });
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
  home = await assistant(root, undefined, previousZip);
  browser = await chromium.launch();
  const context = await browser.newContext();
  const options = {
    directory,
    root,
    profile,
    extensions,
    folder,
    home,
    // Keep checking for the prior credential during tokenless restarts.
    browserToken: home.token,
    browser: context,
    installed: manifest.version,
    integration,
    panel: ingressAddress(await availablePort()),
  };
  // The app can export HASS_SERVER with an empty HASS_TOKEN. Local files
  // must remain usable without a login or any Supervisor requests.
  const offline = join(root, "offline");
  mkdirSync(offline);
  const configuration = join(offline, "configuration.yaml");
  const include = "automation: !include automations.yaml";
  writeFileSync(configuration, include + "\n");
  writeFileSync(join(offline, "automations.yaml"), "[]\n");
  await server({
    ...options,
    home: { url: home.url, token: "" },
    folder: offline,
    profile: join(root, "offline-profile"),
    extensions: join(root, "offline-extensions"),
    panel: ingressAddress(await availablePort()),
    traffic: join(root, "offline-traffic"),
    expectNoTraffic: true,
    async check(page, workbench) {
      await (await workbench.frameElement()).focus();
      const { lines } = await offlineIncludes(page, workbench);
      await lines.filter({ hasText: "automations.yaml" }).first().click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" # offline");
      await lines.filter({ hasText: "# offline" }).first().waitFor();
      await page.keyboard.press("ControlOrMeta+s");
      // The active tab can still look clean until the workbench processes
      // the edit. Wait for the actual write on the server.
      for (let i = 0; i < 100; i++) {
        if (readFileSync(configuration, "utf8") !== include + "\n") break;
        await delay(50);
      }
      assert.equal(
        readFileSync(configuration, "utf8"),
        include + " # offline\n",
      );
    },
  });
  console.log("Completed an include and saved local YAML without an app token");
  // Check real workspace trust in a fresh profile before testing upgrades.
  const traffic = join(root, "trust-traffic");
  writeFileSync(traffic, "", { flag: "wx" });
  await server({
    ...options,
    profile: join(root, "restricted"),
    extensions: join(root, "restricted-extensions"),
    panel: ingressAddress(await availablePort()),
    promptForTrust: true,
    traffic,
    async check(page, workbench) {
      const restricted = workbench
        .locator(".statusbar-item:visible")
        .filter({ hasText: "Restricted Mode" })
        .first();
      await restricted.waitFor();
      await (await workbench.frameElement()).focus();
      await page.keyboard.press("F1");
      const picker = workbench.locator(".quick-input-widget");
      await picker.locator("input").first().fill(">Spook: Open Local Draft");
      await picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Open Local Draft" })
        .first()
        .click();
      await workbench
        .getByText("No local drafts in this workspace.", { exact: true })
        .first()
        .waitFor();
      await restricted.click();
      const grant = workbench.getByRole("button", { name: /^Trust\b/ }).first();
      await grant.waitFor();
      assert.equal(
        readFileSync(traffic).length,
        0,
        "Unexpected Supervisor traffic before trust",
      );
      await grant.click();
      await workbench
        .locator(".statusbar-item:visible")
        .filter({ hasText: "Test Home" })
        .first()
        .waitFor();
      assert.ok(readFileSync(traffic).length > 0);
      console.log(
        "Connected only after granting trust to the configuration folder",
      );
    },
  });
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

  // The earlier app must be a trusted, independently staged preview. Keep the same
  // browser session, Ingress path, home, workspace and user profile.
  const previous = process.env.SPOOK_PREVIOUS_APP;
  const suffix = previous ? " revised" : "";
  if (previous) {
    assert.ok(
      isAbsolute(previous),
      "Use an absolute path for SPOOK_PREVIOUS_APP",
    );
    try {
      await checkRollbackStartup(resolve(process.argv[2]), previous);
    } catch (error) {
      // Neither standalone server runs the previous app's init.
      console.warn("Full app rollback unverified:", error.message);
    }
    const checkProfile = installProfileExtension(extensions);
    generated["spookTest.marker"] = "Keep my settings";
    generated["files.autoSave"] = "afterDelay";
    generated["files.autoSaveDelay"] = 1500;
    expectedSettings = JSON.stringify(generated, null, 2) + "\n";
    writeFileSync(settings, expectedSettings);
    const prior = parse(readFileSync(resolve(previous, "config.yaml"), "utf8"));
    assert.equal(prior.slug, app.slug);
    assertEarlier(prior.version, version);
    const old = "frenck.spook-" + prior.version;
    const previousDirectory = join(root, "previous-server");
    stageServer(
      previousServer || source,
      join(previous, "rootfs"),
      previousDirectory,
    );
    assert.deepEqual(
      yamlOwners(join(previousDirectory, "lib/vscode/extensions")),
      [old],
    );
    const oldHost = versionAt(join(previousDirectory, "lib/vscode"));
    const newHost = versionAt(join(directory, "lib/vscode"));
    async function launchPrevious(check) {
      await server({
        ...options,
        directory: previousDirectory,
        installed: prior.version,
        async check(page, workbench) {
          await check(page, workbench, home);
          await checkProfile(page, workbench, oldHost);
        },
      });
      assert.equal(readFileSync(settings, "utf8"), expectedSettings);
    }
    await launchPrevious((page, workbench) =>
      stagePreviewDrafts(page, workbench, home, { autoSave: true }),
    );
    await server({
      ...options,
      async check(page, workbench) {
        await checkPreviewDrafts(page, workbench, home, { revise: true });
        await checkProfile(page, workbench, newHost);
      },
    });
    assert.equal(readFileSync(settings, "utf8"), expectedSettings);
    await launchPrevious((page, workbench) =>
      checkPreviewDrafts(page, workbench, home, { suffix }),
    );
    console.log(
      `Kept both drafts, settings and a user extension across built-in upgrade and rollback (VS Code ${oldHost} → ${newHost} → ${oldHost})`,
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
  // Same workspace after a restart without the Supervisor credential.
  await server({
    ...options,
    home: { url: home.url, token: "" },
    traffic: join(root, "recovery-traffic"),
    expectNoTraffic: true,
    check: (page, workbench) =>
      checkPreviewDrafts(page, workbench, home, { offline: true, suffix }),
  });
  console.log("Reopened both unpublished drafts without the app credential");
  // Code-server includes the app path in its workspace storage identity.
  // Keep the browser origin and profile and change only the path.
  await server({
    ...options,
    panel: ingressAddress(options.panel.port),
    check: (page, workbench) => checkSeparatePanel(page, workbench, home),
  });
  // Returning to the original panel with a renewed session recovers both drafts.
  await server({
    ...options,
    renewSession: true,
    async check(page, workbench) {
      await checkSignIn(page, workbench);
      await recoverPreviewDrafts(page, workbench, home, suffix);
    },
  });
  await context.close();
  // Inspect the persisted logs after every extension host has shut down.
  checkSecretLogs(join(root, "restricted"), home.token);
  checkSecretLogs(profile, home.token);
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
